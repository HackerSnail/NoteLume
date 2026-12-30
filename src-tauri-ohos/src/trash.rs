//! Per-vault trash. Each unique bucket holds exactly one relative path. Plain
//! nanosecond IDs remain compatible with the original file-only trash format.
//! A directory ID adds its depth so listing never walks into deleted contents.
use super::*;

#[derive(Serialize)]
struct Item {
    id: String,
    path: String,
    stamp: String,
    folder: bool,
    time: u64,
}

pub(super) fn put(vault: &Vault, path: &str, expected: Option<&str>, folder: bool) -> Result<()> {
    let (dir, leaf) = vault.location(path, false)?;
    let meta = dir.symlink_metadata(leaf).map_err(io_error)?;
    if folder != meta.is_dir() || !(meta.is_file() || meta.is_dir()) {
        return Err("escape");
    }
    let depth = path.split('/').count();
    if folder && depth > MAX_DEPTH {
        return Err("escape");
    }
    if !folder
        && (kind(path)? == "image" || expected.is_some())
        && expected != Some(stamp(&meta)?.as_str())
    {
        return Err("conflict");
    }
    let trash = child(&vault.root, ".trash", true)?;
    let mut id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "io")?
        .as_nanos()
        .to_string();
    if folder {
        id.push_str(&format!("-d{depth}"));
    }
    trash.create_dir(&id).map_err(io_error)?;
    let mut dest = child(&trash, &id, false)?;
    if let Some((prefix, _)) = path.rsplit_once('/') {
        for part in prefix.split('/') {
            dest = child(&dest, part, true)?;
        }
    }
    move_new(&dir, leaf, &dest, leaf, &meta)
}

fn inspect(trash: &Dir, id: &str) -> Result<(Item, Dir, cap_std::fs::Metadata)> {
    let (ns, depth) = match id.split_once("-d") {
        Some((ns, suffix)) => {
            let n = suffix.parse::<usize>().map_err(|_| "escape")?;
            if n == 0 || n > MAX_DEPTH || n.to_string() != suffix {
                return Err("escape");
            }
            (ns, Some(n))
        }
        None => (id, None),
    };
    if ns.len() != 19 || !ns.bytes().all(|b| b.is_ascii_digit()) {
        return Err("escape");
    }
    let time = ns.parse::<u64>().map_err(|_| "escape")? / 1_000_000;
    let mut cursor = child(trash, id, false)?;
    let mut parts = Vec::new();
    for level in 1..=MAX_DEPTH + 1 {
        let mut children = cursor.entries().map_err(io_error)?;
        let next = children.next().ok_or("not_found")?.map_err(io_error)?;
        if children.next().is_some() {
            return Err("escape");
        }
        let name = next.file_name().into_string().map_err(|_| "encoding")?;
        if !check_name(&name) {
            return Err("escape");
        }
        let meta = cursor.symlink_metadata(&name).map_err(io_error)?;
        parts.push(name.clone());
        if depth == Some(level) || (depth.is_none() && meta.is_file()) {
            let path = parts.join("/");
            if !safe(&path) || (depth.is_some() && !meta.is_dir()) {
                return Err("escape");
            }
            if depth.is_none() {
                kind(&path)?;
            }
            let item = Item {
                path,
                id: id.to_owned(),
                folder: depth.is_some(),
                time,
                stamp: stamp(&meta)?,
            };
            return Ok((item, cursor, meta));
        }
        cursor = child(&cursor, &name, false)?;
    }
    Err("escape")
}

pub(super) fn list(root: &Dir) -> Result<Value> {
    let trash = match child(root, ".trash", false) {
        Err("not_found") => return Ok(json!([])),
        other => other?,
    };
    let mut items = Vec::new();
    for (i, entry) in trash.entries().map_err(io_error)?.enumerate() {
        if i >= MAX_ENTRIES {
            return Err("too_large");
        }
        let entry = entry.map_err(io_error)?;
        let Ok(id) = entry.file_name().into_string() else {
            continue;
        };
        match inspect(&trash, &id) {
            Ok((item, _, _)) => items.push(item),
            Err("not_found" | "unsupported" | "escape" | "encoding") => (),
            Err(err) => return Err(err),
        }
    }
    items.sort_unstable_by(|a, b| b.id.cmp(&a.id));
    Ok(json!(items))
}

pub(super) fn restore(
    vault: &Vault,
    private: &Dir,
    id: &str,
    path: &str,
    expected: &str,
    name: Option<&str>,
) -> Result<String> {
    let trash = child(&vault.root, ".trash", false)?;
    let (item, dir, meta) = inspect(&trash, id)?;
    if item.path != path || item.stamp != expected {
        return Err("conflict");
    }
    let leaf = path.rsplit('/').next().ok_or("escape")?;
    let new = name.unwrap_or(leaf);
    // Renaming a restored item may change the final component only. Preserve
    // the original extension, including for pictures with the same file kind.
    if !check_name(new) {
        return Err("escape");
    }
    if !item.folder {
        let original_ext = leaf.rsplit_once('.').ok_or("unsupported")?.1;
        let new_ext = new.rsplit_once('.').ok_or("unsupported")?.1;
        if !original_ext.eq_ignore_ascii_case(new_ext) {
            return Err("unsupported");
        }
    }
    let restored = format!("{}{new}", &path[..path.len() - leaf.len()]);
    if !safe(&restored) {
        return Err("escape");
    }
    let _lock = vault.lock(private, &restored)?;
    let (dest, _) = vault.location(&restored, true)?;
    move_new(&dir, leaf, &dest, new, &meta)?;
    // Remove only the known empty ancestors, never recurse or follow a link.
    let mut parents = Vec::new();
    let mut cursor = trash;
    for part in std::iter::once(id).chain(path.split('/').take(path.split('/').count() - 1)) {
        let Ok(next) = child(&cursor, part, false) else {
            return Ok(restored);
        };
        parents.push((cursor, part));
        cursor = next;
    }
    drop(dir);
    drop(cursor);
    for (parent, leaf) in parents.into_iter().rev() {
        if parent.remove_dir(leaf).is_err() {
            break;
        }
    }
    Ok(restored)
}
