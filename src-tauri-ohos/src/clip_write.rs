//! Publish a reviewed Markdown note last. Only referenced, validated raster
//! images can be created alongside it. All paths are relative to this grant.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

#[derive(Deserialize)]
pub struct Clip {
    pub path: String,
    pub content: String,
    pub assets: Vec<Asset>,
}

#[derive(Deserialize)]
pub struct Asset {
    pub name: String,
    pub data: String,
}

const LIMIT: usize = 5 * 1024 * 1024;

impl Asset {
    fn checked(&self, content: &str) -> Result<Vec<u8>> {
        let (base, ext) = self.name.rsplit_once('.').ok_or("escape")?;
        let hash = base.strip_prefix("pasted-").ok_or("escape")?;
        if !(9..=16).contains(&hash.len())
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || !content.contains(&format!("./assets/{}", self.name))
        {
            return Err("escape");
        }
        let bytes = STANDARD.decode(&self.data).map_err(|_| "encoding")?;
        if bytes.len() > LIMIT {
            return Err("too_large");
        }
        let valid = match ext {
            "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR"),
            "jpg" => bytes.starts_with(b"\xff\xd8\xff"),
            "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !valid {
            return Err("clip_image");
        }
        Ok(bytes)
    }
}

impl Vault {
    pub fn commit_clip(&self, private: &Dir, clip: Clip) -> Result<String> {
        let Clip {
            path,
            content,
            assets,
        } = clip;
        validate(&path)?;
        let (folder, leaf) = path.rsplit_once('/').ok_or("escape")?;
        let base = leaf.strip_suffix(".md").ok_or("escape")?;
        if base.is_empty() || leaf.len() > 244 || content.trim().is_empty() {
            return Err("escape");
        }
        if content.len() > MAX_NOTE
            || assets.len() > 31
            || assets.iter().map(|a| a.data.len()).sum::<usize>() > 8 * 1024 * 1024
        {
            return Err("too_large");
        }
        let mut checked = Vec::new();
        for asset in assets {
            let rel = format!("{folder}/assets/{}", asset.name);
            let bytes = asset.checked(&content)?;
            if !files::safe(&rel) || checked.iter().any(|(path, _)| path == &rel) {
                return Err("escape");
            }
            checked.push((rel, bytes));
        }
        self.make_dir(folder)?;
        let (parent, _) = self.location(&path, false)?;
        // Never replace a pre-existing note. A racing create is also caught
        // by save_checked + Stage::commit(create = true).
        let mut chosen = None;
        for n in 1..=999 {
            let name = if n == 1 {
                leaf.to_owned()
            } else {
                format!("{base}-{n}.md")
            };
            match parent.symlink_metadata(&name) {
                Ok(_) => continue,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    chosen = Some(format!("{folder}/{name}"));
                    break;
                }
                Err(err) => return Err(io_error(err)),
            }
        }
        let rel = chosen.ok_or("exists")?;
        validate(&rel)?;
        // An interrupted publish may leave reusable attachments. Never
        // remove an attachment another document might already reference.
        for (asset, bytes) in &checked {
            let (dir, name) = self.location(asset, true)?;
            match read_limited(&dir, name, LIMIT) {
                Ok(old) if &old == bytes => (),
                Ok(_) => return Err("conflict"),
                Err("not_found") => Stage::prepare(&dir, bytes)?.commit(name, true)?,
                Err(e) => return Err(e),
            }
        }
        let input = Save {
            rel: rel.clone(),
            text: content,
            expected_disk_version: None,
            edit_version: 0,
        };
        self.save_checked(private, &input, || {
            for (asset, bytes) in &checked {
                let (dir, name) = self.location(asset, false)?;
                if &read_limited(&dir, name, LIMIT)? != bytes {
                    return Err("conflict");
                }
            }
            Ok(())
        })?;
        Ok(rel)
    }
}
