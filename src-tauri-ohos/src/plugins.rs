//! No general-purpose script reader. Resolve a single declared entry through
//! opened directory handles and tie it to the original manifest + vault.
use super::*;
use serde_json::{json, Value};
use std::collections::BTreeSet;

const ROOTS: [&str; 2] = [".notelume-plugins", "notelume-plugins"];
const MAX_MANIFEST: usize = 32 * 1024;
const MAX_SOURCE: usize = 384 * 1024;

fn folder(dir: &Dir, name: &str) -> Result<Dir> {
    if !dir.symlink_metadata(name).map_err(io_error)?.is_dir() {
        return Err("escape");
    }
    dir.open_dir_nofollow(name).map_err(io_error)
}

fn package_id(id: &str) -> bool {
    check_name(id)
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'-')
}

fn text(parent: &Dir, leaf: &str, limit: usize) -> Result<String> {
    String::from_utf8(read_limited(parent, leaf, limit)?).map_err(|_| "encoding")
}

fn main_name(raw: &str, id: &str) -> Result<String> {
    let data: Value = serde_json::from_str(raw).map_err(|_| "encoding")?;
    if data["id"].as_str() != Some(id) {
        return Err("escape");
    }
    let main = data["main"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("main.js")
        .replace('\\', "/");
    let main = main.strip_prefix("./").unwrap_or(&main);
    if !files::safe(main)
        || main.split('/').count() > 12
        || !(main.ends_with(".js") || main.ends_with(".mjs"))
    {
        return Err("escape");
    }
    Ok(main.to_owned())
}

fn entry<'a>(package: &Dir, path: &'a str) -> Result<(Dir, &'a str)> {
    let mut dir = package.try_clone().map_err(io_error)?;
    let mut parts = path.split('/');
    let leaf = parts.next_back().ok_or("escape")?;
    for part in parts {
        dir = folder(&dir, part)?;
    }
    Ok((dir, leaf))
}

impl Vault {
    pub fn list_plugins(&self) -> Result<Value> {
        let mut seen = BTreeSet::new();
        let mut packages = Vec::new();
        let mut legacy = Vec::new();
        let mut total = 0;
        for base in ROOTS {
            let dir = match folder(&self.root, base) {
                Ok(d) => d,
                Err("not_found" | "escape") => continue,
                Err(err) => return Err(err),
            };
            for (index, row) in dir.entries().map_err(io_error)?.enumerate() {
                if index >= 1024 {
                    return Err("too_large");
                }
                let row = row.map_err(io_error)?;
                let Ok(id) = row.file_name().into_string() else {
                    continue;
                };
                let kind = row.file_type().map_err(io_error)?;
                if kind.is_file()
                    && (id.ends_with(".js") || id.ends_with(".mjs"))
                    && legacy.len() < 32
                {
                    legacy.push(id);
                    continue;
                }
                if !kind.is_dir() || !package_id(&id) || !seen.insert(id.clone()) {
                    continue;
                }
                let package = folder(&dir, &id)?;
                let raw = text(&package, "manifest.json", MAX_MANIFEST).unwrap_or_default();
                total += raw.len();
                if total > 512 * 1024 || packages.len() >= 64 {
                    return Err("too_large");
                }
                let exists = main_name(&raw, &id).is_ok_and(|path| {
                    entry(&package, &path).is_ok_and(|(d, leaf)| open_regular(&d, leaf).is_ok())
                });
                packages.push(json!({
                    "dirName": id, "manifestRaw": raw, "baseDir": base, "mainExists": exists,
                }));
            }
        }
        packages.sort_by(|a, b| a["dirName"].as_str().cmp(&b["dirName"].as_str()));
        legacy.sort();
        Ok(json!({"packages": packages, "legacyFlat": legacy}))
    }

    pub fn read_plugin(&self, path: &str, raw: &str) -> Result<Value> {
        let mut parts = path.splitn(3, '/');
        let base = parts.next().ok_or("escape")?;
        let id = parts.next().ok_or("escape")?;
        let main = parts.next().ok_or("escape")?;
        if !ROOTS.contains(&base) || !package_id(id) || raw.len() > MAX_MANIFEST {
            return Err("escape");
        }
        let package = folder(&folder(&self.root, base)?, id)?;
        if text(&package, "manifest.json", MAX_MANIFEST)? != raw {
            return Err("conflict");
        }
        if main_name(raw, id)? != main {
            return Err("escape");
        }
        let (dir, name) = entry(&package, main)?;
        let source = text(&dir, name, MAX_SOURCE)?;
        let scope = digest(format!("{}\0{base}\0{id}", self.session.vault_id).as_bytes());
        let fingerprint = digest(format!("{raw}\0{main}\0{source}").as_bytes());
        Ok(json!({"source": source, "scope": scope, "fingerprint": fingerprint}))
    }
}
