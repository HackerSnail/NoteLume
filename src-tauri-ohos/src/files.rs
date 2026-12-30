//! Non-Markdown documents, bounded reads for search, and directory operations.
//! Traverse each ancestor relative to a verified open handle without following links.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;

#[path = "trash.rs"]
mod trash;

pub(super) const MAX_IMAGE: usize = 24 * 1024 * 1024;
const MAX_BATCH: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Request {
    Entries,
    ListPlugins,
    ReadPlugin {
        path: String,
        manifest: String,
    },
    Batch {
        paths: Vec<String>,
    },
    Metadata {
        path: String,
    },
    Mkdir {
        path: String,
    },
    Rename {
        from: String,
        to: String,
    },
    Trash {
        path: String,
        stamp: Option<String>,
        #[serde(default)]
        folder: bool,
    },
    ListTrash,
    RestoreTrash {
        id: String,
        path: String,
        stamp: String,
        name: Option<String>,
    },
    ReadCanvas {
        path: String,
    },
    WriteCanvas {
        path: String,
        content: String,
        expected: Option<String>,
    },
    ReadImage {
        path: String,
    },
    Import {
        path: String,
        data: String,
    },
    OpenDaily {
        path: String,
        seed: String,
    },
    SaveDaily {
        path: String,
        expected: String,
        content: String,
    },
}

impl Request {
    pub fn private_daily(mut self, private: &Dir) -> Result<Value> {
        let path = match &mut self {
            Request::OpenDaily { path, .. } | Request::SaveDaily { path, .. } => path,
            _ => return Err("operation"),
        };
        // Shared capture has a fixed root under the app's local notebook.
        // A caller cannot select a private document or pass a relative path.
        if !check_name(path) || !is_markdown(path) {
            return Err("escape");
        }
        *path = format!("Daily/{path}");
        Vault::scratch(private, 0)?.files(private, self)
    }
}

pub(super) fn safe(rel: &str) -> bool {
    rel.len() <= 4096 && rel.split('/').count() <= MAX_DEPTH + 1 && rel.split('/').all(check_name)
}

pub(super) fn image_mime(rel: &str) -> Option<&'static str> {
    Some(
        match rel.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "png" => "image/png",
            "jpeg" | "jpg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "bmp" => "image/bmp",
            "ico" => "image/x-icon",
            "avif" => "image/avif",
            _ => return None,
        },
    )
}

pub(super) fn kind(rel: &str) -> Result<&'static str> {
    if !safe(rel) {
        return Err("escape");
    }
    if is_markdown(rel) {
        Ok("md")
    } else if rel.to_ascii_lowercase().ends_with(".canvas") {
        Ok("canvas")
    } else if image_mime(rel).is_some() {
        Ok("image")
    } else {
        Err("unsupported")
    }
}

pub(super) fn stamp(meta: &cap_std::fs::Metadata) -> Result<String> {
    let time = meta
        .modified()
        .map_err(io_error)?
        .into_std()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO);
    Ok(format!(
        "{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.len(),
        time.as_nanos()
    ))
}

fn child(dir: &Dir, name: &str, create: bool) -> Result<Dir> {
    if create {
        if let Err(e) = dir.create_dir(name) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(io_error(e));
            }
        }
    }
    if !dir.symlink_metadata(name).map_err(io_error)?.is_dir() {
        return Err("escape");
    }
    dir.open_dir_nofollow(name).map_err(io_error)
}

// Some Picker providers only implement plain rename. A check followed by
// rename could overwrite a file created in between. Use an exclusive copy,
// keeping both versions if either side changes before removal.
#[cfg(any(target_env = "ohos", test))]
pub(super) fn move_exclusive(
    dir: &Dir,
    leaf: &str,
    dest: &Dir,
    new: &str,
    meta: &cap_std::fs::Metadata,
    before_remove: impl FnOnce(),
) -> Result<()> {
    let source_stamp = stamp(meta)?;
    let unchanged = || {
        let current = dir.symlink_metadata(leaf).map_err(io_error)?;
        if current.is_dir() != meta.is_dir()
            || current.is_file() != meta.is_file()
            || stamp(&current)? != source_stamp
        {
            return Err("conflict");
        }
        Ok(())
    };
    unchanged()?;
    if meta.is_dir() {
        // POSIX can only replace an empty directory with another directory.
        // Reserve that name atomically. Never merge or recursively copy a tree.
        dest.create_dir(new).map_err(io_error)?;
        let reservation = dest.symlink_metadata(new).map_err(io_error)?;
        let ours = || {
            dest.symlink_metadata(new).is_ok_and(|m| {
                m.is_dir() && (m.dev(), m.ino()) == (reservation.dev(), reservation.ino())
            })
        };
        before_remove();
        if !ours() {
            return Err("conflict");
        }
        let result = unchanged().and_then(|()| dir.rename(leaf, dest, new).map_err(io_error));
        if result.is_err() && ours() {
            // Non-recursive: preserve any file another process added.
            let _ = dest.remove_dir(new);
        }
        return result;
    }
    if !meta.is_file() {
        return Err("escape");
    }
    let bytes = read_limited(dir, leaf, MAX_IMAGE)?;
    unchanged()?;
    Stage::prepare(dest, &bytes)?.copy_exclusive(new)?;
    let written = identity(&open_regular(dest, new)?)?;
    before_remove();
    if read_limited(dest, new, MAX_IMAGE)? != bytes
        || identity(&open_regular(dest, new)?)? != written
        || read_limited(dir, leaf, MAX_IMAGE)? != bytes
    {
        return Err("conflict");
    }
    unchanged()?;
    dir.remove_file(leaf).map_err(|_| "uncertain")
}

fn move_new(
    dir: &Dir,
    leaf: &str,
    dest: &Dir,
    new: &str,
    meta: &cap_std::fs::Metadata,
) -> Result<()> {
    #[cfg(target_env = "ohos")]
    return match rustix::fs::renameat_with(dir, leaf, dest, new, rustix::fs::RenameFlags::NOREPLACE)
    {
        Ok(()) => Ok(()),
        Err(rustix::io::Errno::INVAL | rustix::io::Errno::NOSYS | rustix::io::Errno::OPNOTSUPP) => {
            move_exclusive(dir, leaf, dest, new, meta, || {})
        }
        Err(err) => Err(io_error(err.into())),
    };
    #[cfg(not(target_env = "ohos"))]
    {
        let _ = meta;
        if dest.symlink_metadata(new).is_ok() {
            return Err("exists");
        }
        dir.rename(leaf, dest, new).map_err(io_error)
    }
}

impl Vault {
    #[cfg(target_env = "ohos")]
    pub fn is_image_path(&self, rel: &str) -> bool {
        kind(rel) == Ok("image")
    }

    pub fn make_dir(&self, rel: &str) -> Result<()> {
        if !safe(rel) || rel.split('/').count() > MAX_DEPTH {
            return Err("escape");
        }
        let mut dir = self.root.try_clone().map_err(io_error)?;
        for part in rel.split('/') {
            dir = child(&dir, part, true)?;
        }
        Ok(())
    }

    pub(super) fn location<'a>(&self, rel: &'a str, create: bool) -> Result<(Dir, &'a str)> {
        if !safe(rel) {
            return Err("escape");
        }
        let mut dir = self.root.try_clone().map_err(io_error)?;
        let mut parts = rel.split('/');
        let leaf = parts.next_back().ok_or("escape")?;
        for part in parts {
            dir = child(&dir, part, create)?;
        }
        Ok((dir, leaf))
    }

    /// Only ArkTS receives the returned directory. Never send a native path to
    /// the WebView or accept a directory URI supplied by a note.
    pub fn picker_directory(&self, rel: &str) -> Result<String> {
        if self.is_scratch() {
            return Err("unsupported");
        }
        if rel.is_empty() {
            return Ok(String::new());
        }
        let (dir, leaf) = self.location(rel, false)?;
        let item = dir.symlink_metadata(leaf).map_err(io_error)?;
        if item.is_dir() {
            child(&dir, leaf, false)?;
            return Ok(rel.to_owned());
        }
        if !item.is_file() {
            return Err("escape");
        }
        kind(rel)?;
        Ok(rel
            .rsplit_once('/')
            .map_or("", |(parent, _)| parent)
            .to_owned())
    }

    fn entries(
        dir: &Dir,
        prefix: &str,
        depth: usize,
        count: &mut usize,
        out: &mut Vec<Value>,
    ) -> Result<()> {
        if depth > MAX_DEPTH {
            return Err("too_large");
        }
        for item in dir.entries().map_err(io_error)? {
            *count += 1;
            if *count > MAX_ENTRIES {
                return Err("too_large");
            }
            let item = item.map_err(io_error)?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if !check_name(&name) {
                continue;
            }
            let ty = item.file_type().map_err(io_error)?;
            let path = format!("{prefix}{name}");
            if ty.is_dir() {
                if matches!(name.as_str(), "node_modules" | "target" | "dist") {
                    continue;
                }
                out.push(json!({"path":path,"type":"folder"}));
                Self::entries(
                    &child(dir, &name, false)?,
                    &format!("{path}/"),
                    depth + 1,
                    count,
                    out,
                )?;
            } else if ty.is_file() {
                if let Ok(k) = kind(&path) {
                    let meta = dir.symlink_metadata(&name).map_err(io_error)?;
                    out.push(json!({"path":path,"type":"file","fileKind":k,"stamp":stamp(&meta)?,"size":meta.len()}));
                }
            }
        }
        Ok(())
    }

    pub fn import(&self, path: &str, data: &str) -> Result<String> {
        let k = kind(path)?;
        let limit = if k == "image" { MAX_IMAGE } else { MAX_NOTE };
        if data.len() > (limit + 2) / 3 * 4 {
            return Err("too_large");
        }
        let bytes = STANDARD.decode(data).map_err(|_| "encoding")?;
        if bytes.len() > limit {
            return Err("too_large");
        }
        if k == "image" {
            let mime = image_mime(path)
                .and_then(|m| m.strip_prefix("image/"))
                .ok_or("image_format")?;
            images::validate(mime, &bytes, false)?;
        } else {
            std::str::from_utf8(&bytes).map_err(|_| "encoding")?;
        }
        let (dir, leaf) = self.location(path, true)?;
        let mut dest = path.to_owned();
        let mut name = leaf.to_owned();
        if let Ok(old) = read_limited(&dir, leaf, limit) {
            if old == bytes {
                return Ok(dest);
            }
            let (base, ext) = leaf.rsplit_once('.').ok_or("escape")?;
            name = format!("{base}-{}.{ext}", &digest(&bytes)[..12]);
            if !check_name(&name) {
                return Err("escape");
            }
            dest = format!("{}{}", &path[..path.len() - leaf.len()], name);
            if read_limited(&dir, &name, limit).is_ok_and(|v| v == bytes) {
                return Ok(dest);
            }
        }
        Stage::prepare(&dir, &bytes)?.commit(&name, true)?;
        Ok(dest)
    }

    pub fn files(&self, private: &Dir, request: Request) -> Result<Value> {
        match request {
            Request::ListPlugins => self.list_plugins(),
            Request::ReadPlugin { path, manifest } => self.read_plugin(&path, &manifest),
            Request::Entries => {
                let mut out = Vec::new();
                Self::entries(&self.root, "", 0, &mut 0, &mut out)?;
                Ok(Value::Array(out))
            }
            Request::Batch { paths } => {
                if paths.len() > 64 {
                    return Err("too_large");
                }
                let mut docs = Vec::new();
                let mut size = 0;
                for path in paths {
                    validate(&path)?;
                    match self.read(&path) {
                        Ok(note) => {
                            if size + note.text.len() > MAX_BATCH {
                                break;
                            }
                            size += note.text.len();
                            docs.push(json!({"path":path,"content":note.text}));
                        }
                        Err("not_found" | "encoding" | "too_large") => {
                            docs.push(json!({"path":path,"content":null}))
                        }
                        Err(e) => return Err(e),
                    }
                }
                Ok(Value::Array(docs))
            }
            Request::Metadata { path } => {
                kind(&path)?;
                let (dir, leaf) = self.location(&path, false)?;
                let meta = open_regular(&dir, leaf)?.metadata().map_err(io_error)?;
                let ms = |time: io::Result<cap_std::time::SystemTime>| {
                    time.ok()?
                        .into_std()
                        .duration_since(UNIX_EPOCH)
                        .ok()
                        .map(|v| v.as_millis() as u64)
                };
                Ok(
                    json!({"size":meta.len(),"created":ms(meta.created()),"modified":ms(meta.modified())}),
                )
            }
            Request::Mkdir { path } => {
                self.make_dir(&path)?;
                Ok(Value::Null)
            }
            Request::Rename { from, to } => {
                let _lock = self.lock(private, &from)?;
                let (dir, leaf) = self.location(&from, false)?;
                let (dest, new) = self.location(&to, false)?;
                let meta = dir.symlink_metadata(leaf).map_err(io_error)?;
                if meta.is_file() {
                    if kind(&from)? != kind(&to)? {
                        return Err("unsupported");
                    }
                } else if !meta.is_dir() || to.starts_with(&format!("{from}/")) {
                    return Err("escape");
                }
                move_new(&dir, leaf, &dest, new, &meta)?;
                Ok(Value::Null)
            }
            Request::Trash {
                path,
                stamp: expected,
                folder,
            } => {
                let _lock = self.lock(private, &path)?;
                trash::put(self, &path, expected.as_deref(), folder)?;
                Ok(Value::Null)
            }
            Request::ListTrash => trash::list(&self.root),
            Request::RestoreTrash {
                id,
                path,
                stamp,
                name,
            } => {
                let restored = trash::restore(self, private, &id, &path, &stamp, name.as_deref())?;
                Ok(Value::String(restored))
            }
            Request::ReadCanvas { path } => {
                if kind(&path)? != "canvas" {
                    return Err("escape");
                }
                let (dir, leaf) = self.location(&path, false)?;
                let bytes = read_limited(&dir, leaf, MAX_NOTE)?;
                Ok(
                    json!({"revision":digest(&bytes),"content":std::str::from_utf8(&bytes).map_err(|_| "encoding")?}),
                )
            }
            Request::WriteCanvas {
                path,
                content,
                expected,
            } => {
                if kind(&path)? != "canvas" {
                    return Err("escape");
                }
                if content.len() > MAX_NOTE {
                    return Err("too_large");
                }
                let _lock = self.lock(private, &path)?;
                let (dir, leaf) = self.location(&path, expected.is_none())?;
                let stage = Stage::prepare(&dir, content.as_bytes())?;
                if let Some(ref version) = expected {
                    let old = read_limited(&dir, leaf, MAX_NOTE)?;
                    if digest(&old) != *version {
                        return Err("conflict");
                    }
                    store_private(
                        private,
                        &format!(
                            "canvas-{}.bak",
                            digest(format!("{}\0{path}", self.session.vault_id).as_bytes())
                        ),
                        &old,
                    )?;
                    if read_limited(&dir, leaf, MAX_NOTE)? != old {
                        return Err("conflict");
                    }
                }
                stage.commit(leaf, expected.is_none())?;
                Ok(json!(digest(content.as_bytes())))
            }
            Request::ReadImage { path } => {
                let mime = image_mime(&path).ok_or("escape")?;
                let (dir, leaf) = self.location(&path, false)?;
                let bytes = read_limited(&dir, leaf, MAX_IMAGE)?;
                Ok(json!(format!(
                    "data:{mime};base64,{}",
                    STANDARD.encode(bytes)
                )))
            }
            Request::Import { path, data } => Ok(json!(self.import(&path, &data)?)),
            Request::OpenDaily { path, seed } => {
                validate(&path)?;
                let _lock = self.lock(private, &path)?;
                match self.read(&path) {
                    Ok(note) => Ok(json!(note.text)),
                    Err("not_found") => {
                        if let Some((parent, _)) = path.rsplit_once('/') {
                            self.make_dir(parent)?;
                        }
                        self.save(
                            private,
                            &Save {
                                rel: path,
                                text: seed.clone(),
                                expected_disk_version: None,
                                edit_version: 0,
                            },
                        )?;
                        Ok(json!(seed))
                    }
                    Err(err) => Err(err),
                }
            }
            Request::SaveDaily {
                path,
                expected,
                content,
            } => {
                validate(&path)?;
                let _lock = self.lock(private, &path)?;
                let current = match self.read(&path) {
                    Ok(note) => note,
                    Err("not_found") => return Ok(json!(false)),
                    Err(err) => return Err(err),
                };
                if current.text == content {
                    return Ok(json!(true));
                }
                if current.text != expected {
                    return Ok(json!(false));
                }
                match self.save(
                    private,
                    &Save {
                        rel: path,
                        text: content,
                        expected_disk_version: Some(current.disk_version),
                        edit_version: 0,
                    },
                ) {
                    Ok(_) => Ok(json!(true)),
                    Err("conflict") => Ok(json!(false)),
                    Err(err) => Err(err),
                }
            }
        }
    }
}
