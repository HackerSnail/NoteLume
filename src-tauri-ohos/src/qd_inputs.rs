//! Quarkdown on Harmony uses only virtual, vault-relative names. Metadata,
//! directory enumeration and reads all start at the captured directory handle.
//! A program installed from the registry can only be loaded from private cache.
use super::*;
use crate::qd::{self, io::FileSource};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::PathBuf,
};

const MAX_FILE: usize = 2 * 1024 * 1024;
const MAX_ITEMS: usize = 4096;
const NO_ACCESS: &str = "只有在本次打开的笔记库中允许 Quarkdown 读取数据后才能使用此功能。";
const INVALID: &str = "仅支持文档所在目录及子目录中的可读文件。";
const TOO_MUCH: &str = "本次 Quarkdown 求值读取的文件过大或过多。";

fn data_file(name: &str) -> bool {
    matches!(
        name.rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref(),
        Some("md" | "markdown" | "qd" | "txt" | "json" | "csv" | "bib" | "tsv")
    )
}

fn valid(path: &str) -> bool {
    path.is_empty()
        || (files::safe(path)
            && !path.split('/').any(|p| {
                p.eq_ignore_ascii_case("notelume-plugins")
                    || p.chars()
                        .any(|c| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
            }))
}

fn join(base: &str, name: &str) -> String {
    if base.is_empty() {
        name.to_owned()
    } else {
        format!("{base}/{name}")
    }
}

type Answer<T> = std::result::Result<T, String>;

struct Inputs {
    root: Option<Dir>,
    private: Dir,
    bytes: Cell<usize>,
    steps: Cell<usize>,
    info: RefCell<HashMap<PathBuf, (bool, u128)>>,
}

impl Inputs {
    fn visit(&self) -> Answer<()> {
        let count = self.steps.get() + 1;
        if count > MAX_ITEMS {
            return Err(TOO_MUCH.into());
        }
        self.steps.set(count);
        Ok(())
    }

    fn directory(&self, path: &str) -> Answer<Dir> {
        let root = self.root.as_ref().ok_or(NO_ACCESS)?;
        if !valid(path) {
            return Err(INVALID.into());
        }
        let mut dir = root.try_clone().map_err(|_| INVALID)?;
        for part in path.split('/').filter(|p| !p.is_empty()) {
            dir = dir.open_dir_nofollow(part).map_err(|_| INVALID)?;
        }
        Ok(dir)
    }

    fn record(&self, path: &Path, meta: cap_std::fs::Metadata) -> Answer<(bool, u128)> {
        if !(meta.is_dir() || meta.is_file() && data_file(path.to_str().ok_or(INVALID)?)) {
            return Err(INVALID.into());
        }
        let stamp = meta
            .modified()
            .ok()
            .and_then(|t| t.into_std().duration_since(UNIX_EPOCH).ok())
            .map_or(0, |t| t.as_millis());
        let result = (meta.is_dir(), stamp);
        self.info.borrow_mut().insert(path.to_owned(), result);
        Ok(result)
    }

    fn debit(&self, len: usize) -> Answer<()> {
        let left = self.bytes.get().checked_sub(len).ok_or(TOO_MUCH)?;
        self.bytes.set(left);
        Ok(())
    }
}

impl FileSource for Inputs {
    fn resolve(&self, base: &Path, name: &str) -> Answer<PathBuf> {
        if self.root.is_none() {
            return Err(NO_ACCESS.into());
        }
        self.visit()?;
        if name.is_empty() || name.starts_with('/') || name.contains(['\\', ':']) {
            return Err(INVALID.into());
        }
        let base = base.to_str().ok_or(INVALID)?;
        let rel = name.trim_start_matches("./");
        let s = if rel == "." || rel.is_empty() {
            base.to_owned()
        } else {
            if !valid(rel) {
                return Err(INVALID.into());
            }
            join(base, rel)
        };
        if !valid(&s) {
            return Err(INVALID.into());
        }
        let path = PathBuf::from(s);
        self.metadata(&path)?;
        Ok(path)
    }

    fn read(&self, path: &Path) -> Answer<String> {
        self.visit()?;
        let p = path.to_str().ok_or(INVALID)?;
        if !valid(p) || !data_file(p) {
            return Err(INVALID.into());
        }
        let (dir, leaf) = p.rsplit_once('/').unwrap_or(("", p));
        let parent = self.directory(dir)?;
        let bytes =
            read_limited(&parent, leaf, MAX_FILE.min(self.bytes.get())).map_err(|error| {
                if error == "too_large" {
                    TOO_MUCH
                } else {
                    INVALID
                }
            })?;
        self.debit(bytes.len())?;
        if bytes.contains(&0) {
            return Err(INVALID.into());
        }
        String::from_utf8(bytes).map_err(|_| INVALID.into())
    }

    fn metadata(&self, path: &Path) -> Answer<(bool, u128)> {
        if self.root.is_none() {
            return Err(NO_ACCESS.into());
        }
        if let Some(row) = self.info.borrow().get(path) {
            return Ok(*row);
        }
        let p = path.to_str().ok_or(INVALID)?;
        if p.is_empty() {
            return Ok((true, 0));
        }
        if !valid(p) {
            return Err(INVALID.into());
        }
        let (dir, leaf) = p.rsplit_once('/').unwrap_or(("", p));
        let parent = self.directory(dir)?;
        self.record(path, parent.symlink_metadata(leaf).map_err(|_| INVALID)?)
    }

    fn list(&self, dir: &Path, recursive: bool) -> Answer<Vec<PathBuf>> {
        let mut pending = vec![dir.to_str().ok_or(INVALID)?.to_owned()];
        let mut out = Vec::new();
        while let Some(base) = pending.pop() {
            let folder = self.directory(&base)?;
            for entry in folder.entries().map_err(|_| INVALID)? {
                self.visit()?;
                let entry = entry.map_err(|_| INVALID)?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                let path = join(&base, &name);
                if !valid(&path) {
                    continue;
                }
                let kind = entry.file_type().map_err(|_| INVALID)?;
                if !(kind.is_dir() || kind.is_file() && data_file(&name)) {
                    continue;
                }
                let meta = folder.symlink_metadata(&name).map_err(|_| INVALID)?;
                if meta.file_type().is_symlink() {
                    continue;
                }
                let (is_dir, _) = self.record(Path::new(&path), meta)?;
                if is_dir && recursive {
                    pending.push(path.clone())
                }
                out.push(PathBuf::from(path));
            }
        }
        out.sort();
        Ok(out)
    }

    fn library(&self, name: &str, ignore_case: bool) -> Answer<Option<String>> {
        let root = self.root.as_ref().ok_or(NO_ACCESS)?;
        match root.symlink_metadata("Libraries") {
            Ok(info) if info.is_dir() => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(INVALID.into()),
        }
        let mut found = None;
        for path in self.list(Path::new("Libraries"), false)? {
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("qd"))
            {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem == name || ignore_case && stem.to_lowercase() == name.to_lowercase() {
                if found.is_some() {
                    return Err("库名不唯一".into());
                }
                found = Some(self.read(&path)?);
            }
        }
        Ok(found)
    }

    fn package(&self, name: &str, version: &str) -> Answer<String> {
        self.visit()?;
        let source = super::qd_packages::load(&self.private, name, version)
            .map_err(|_| "包未安装或缓存无效，请使用「安装 Quarkdown 包」安装指定版本。")?;
        self.debit(source.len())?;
        Ok(source)
    }
}

pub fn evaluate(
    vault: &Vault,
    private: &Dir,
    md: String,
    dir: Option<String>,
    allow: bool,
) -> Result<Value> {
    if md.len() > MAX_NOTE {
        return Err("too_large");
    }
    if dir.as_deref().is_some_and(|s| !valid(s)) {
        return Err("escape");
    }
    let mut ev = qd::eval::Evaluator::new(qd::stdlib::builtins(), dir.map(PathBuf::from));
    ev.source = Some(Box::new(Inputs {
        root: if allow {
            Some(vault.root.try_clone().map_err(io_error)?)
        } else {
            None
        },
        private: private.try_clone().map_err(io_error)?,
        bytes: Cell::new(MAX_NOTE),
        steps: Cell::new(0),
        info: RefCell::default(),
    }));
    let blocks = qd::parser::parse_document(&md);
    let (expanded, diags) = qd::eval::eval_configured(&blocks, ev);
    if expanded.len() > MAX_NOTE {
        return Err("too_large");
    }
    let diagnostics: Vec<_> = diags
        .into_iter()
        .take(512)
        .map(|d| json!({"line":d.line,"message":d.message}))
        .collect();
    Ok(json!({"expanded": expanded, "diagnostics":diagnostics}))
}
