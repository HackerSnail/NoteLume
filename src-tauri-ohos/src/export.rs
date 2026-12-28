//! Stage a single ZIP or standalone HTML in an unnamed private file.
//! No output path is writable from the WebView.
use super::*;
use base64::{engine::general_purpose::STANDARD, write::EncoderWriter};
use std::{collections::HashSet, io::Seek};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const MAX_TOTAL: usize = 512 * 1024 * 1024;
const MAX_PAGE: usize = 32 * 1024 * 1024;

fn staging(private: &Dir, id: &str) -> Result<File> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("operation");
    }
    let leaf = format!(".notelume-export-{id}.tmp");
    let mut opts = OpenOptions::new();
    opts.create_new(true)
        .read(true)
        .write(true)
        .follow(FollowSymlinks::No);
    let file = private.open_with(&leaf, &opts).map_err(io_error)?;
    // The descriptor stays live until the picker finishes. Cancellation,
    // switching a vault and process death leave no note copies on disk.
    private.remove_file(&leaf).map_err(io_error)?;
    Ok(file)
}

#[derive(Deserialize)]
pub struct Image {
    pub path: String,
    pub stamp: String,
}

#[derive(Deserialize)]
pub struct Html {
    pub name: String,
    pub parts: Vec<String>,
    pub images: Vec<Image>,
}

impl Html {
    // The renderer splits only at the src of a resolved local image. Stream
    // the bytes straight into the file instead of round-tripping potentially
    // hundreds of megabytes of base64 through JS and the ability bridge.
    pub fn stage(self, vault: &Vault, private: &Dir, id: &str) -> Result<(String, File)> {
        if !check_name(&self.name) || !self.name.ends_with(".html") {
            return Err("escape");
        }
        if self.parts.len() != self.images.len() + 1 || self.images.len() > MAX_ENTRIES {
            return Err("operation");
        }
        let mut total: usize = self.parts.iter().map(String::len).sum();
        if total == 0 || total > MAX_PAGE {
            return Err("too_large");
        }
        let mut output = staging(private, id)?;
        output
            .write_all(self.parts[0].as_bytes())
            .map_err(io_error)?;
        for (image, tail) in self.images.iter().zip(&self.parts[1..]) {
            if files::kind(&image.path)? != "image" {
                return Err("unsupported");
            }
            let mime = files::image_mime(&image.path).ok_or("unsupported")?;
            let (parent, leaf) = vault.location(&image.path, false)?;
            let mut input = open_regular(&parent, leaf)?;
            let meta = input.metadata().map_err(io_error)?;
            if files::stamp(&meta)? != image.stamp {
                return Err("conflict");
            }
            if meta.len() > files::MAX_IMAGE as u64 {
                return Err("too_large");
            }
            let prefix = format!("data:{mime};base64,");
            total = total
                .checked_add(prefix.len() + (meta.len() as usize).div_ceil(3) * 4)
                .ok_or("too_large")?;
            if total > MAX_TOTAL {
                return Err("too_large");
            }
            output.write_all(prefix.as_bytes()).map_err(io_error)?;
            let mut encoder = EncoderWriter::new(&mut output, &STANDARD);
            let count =
                io::copy(&mut (&mut input).take(meta.len() + 1), &mut encoder).map_err(io_error)?;
            encoder.finish().map_err(io_error)?;
            drop(encoder);
            if count != meta.len()
                || files::stamp(&parent.symlink_metadata(leaf).map_err(io_error)?)? != image.stamp
            {
                return Err("conflict");
            }
            output.write_all(tail.as_bytes()).map_err(io_error)?;
        }
        output.sync_all().map_err(io_error)?;
        if output.metadata().map_err(io_error)?.len() != total as u64 {
            return Err("io");
        }
        output.rewind().map_err(io_error)?;
        Ok((self.name, output))
    }
}

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Site,
    Markdown,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Step {
    Begin { format: Format },
    Text { path: String, content: String },
    Images { paths: Vec<String> },
    Finish,
    Abort,
}

pub struct Archive {
    pub id: String,
    pub format: Format,
    writer: ZipWriter<File>,
    names: HashSet<String>,
    total: usize,
    pages: usize,
}

impl Archive {
    pub fn new(private: &Dir, id: String, format: Format) -> Result<Self> {
        let file = staging(private, &id)?;
        Ok(Self {
            id,
            format,
            writer: ZipWriter::new(file),
            names: HashSet::new(),
            total: 0,
            pages: 0,
        })
    }

    pub fn text(&mut self, rel: &str, content: &str) -> Result<()> {
        let page = match self.format {
            Format::Markdown => {
                validate(rel)?;
                true
            }
            Format::Site => match rel {
                "index.html" | "search.html" | "search-index.json" | "assets/site.css" => false,
                _ if rel.ends_with(".html") => true,
                _ => return Err("unsupported"),
            },
        };
        if content.len() > MAX_PAGE {
            return Err("too_large");
        }
        self.add(rel, content.as_bytes(), CompressionMethod::Deflated)?;
        if page {
            self.pages += 1;
        }
        Ok(())
    }

    pub fn images(&mut self, vault: &Vault, paths: Vec<String>) -> Result<()> {
        if paths.len() > 64 {
            return Err("too_large");
        }
        for path in paths {
            if files::kind(&path)? != "image" {
                return Err("unsupported");
            }
            let (parent, leaf) = vault.location(&path, false)?;
            let bytes = read_limited(&parent, leaf, files::MAX_IMAGE)?;
            let target = if self.format == Format::Site {
                format!("notes/{path}")
            } else {
                path
            };
            self.add(&target, &bytes, CompressionMethod::Stored)?;
        }
        Ok(())
    }

    fn add(&mut self, rel: &str, bytes: &[u8], method: CompressionMethod) -> Result<()> {
        if !files::safe(rel) || rel.split('/').any(|part| part.ends_with(['.', ' '])) {
            return Err("escape");
        }
        self.total = self
            .total
            .checked_add(bytes.len() + rel.len())
            .ok_or("too_large")?;
        if self.total > MAX_TOTAL || self.names.len() >= MAX_ENTRIES {
            return Err("too_large");
        }
        if !self.names.insert(rel.to_lowercase()) {
            return Err("exists");
        }
        let options = SimpleFileOptions::default().compression_method(method);
        self.writer.start_file(rel, options).map_err(|_| "io")?;
        self.writer.write_all(bytes).map_err(io_error)
    }

    pub fn finish(self) -> Result<File> {
        if self.pages == 0
            || (self.format == Format::Site
                && [
                    "index.html",
                    "search.html",
                    "search-index.json",
                    "assets/site.css",
                ]
                .iter()
                .any(|name| !self.names.contains(*name)))
        {
            return Err("operation");
        }
        let mut file = self.writer.finish().map_err(|_| "io")?;
        file.sync_all().map_err(io_error)?;
        file.rewind().map_err(io_error)?;
        Ok(file)
    }
}
