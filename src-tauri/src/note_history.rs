//! 历史快照按完整相对路径分组。旧格式没有目录信息，只能展示供用户核对。
use crate::note_storage::{
    digest, is_link, private_dir, unique_id, validate_rel, write_new, Staged,
};
use crate::ui_msg;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const BASE: &str = ".notelume-backup";

fn folder(root: &Path, day: &str) -> Result<PathBuf, String> {
    private_dir(&private_dir(&root.join(BASE))?.join(day))
}

fn key(rel: &str) -> String {
    digest(rel.as_bytes())
}

// 每篇一个滚动的写前副本。定时保存频繁时也不会每两秒积累一份整篇历史。
pub(super) fn save_previous(root: &Path, rel: &str, previous: &str) -> Result<(), String> {
    let dir = folder(root, "previous")?;
    let path = dir.join(format!("{}.md", key(rel)));
    Staged::new(&path, previous.as_bytes())
        .and_then(|tmp| tmp.replace(&path))
        .map_err(|e| ui_msg!("writeBackupFailed", "err" => e))
}

#[derive(Deserialize)]
pub(crate) struct BackupArgs {
    path: String,
    content: String,
}

#[tauri::command(async)]
pub(crate) fn backup_write(vault_root: String, args: BackupArgs) -> Result<String, String> {
    validate_rel(&args.path)?;
    let root = fs::canonicalize(vault_root).map_err(|e| e.to_string())?;
    save_snapshot(&root, &args.path, &args.content)
}

pub(super) fn save_snapshot(root: &Path, rel: &str, content: &str) -> Result<String, String> {
    let now = Local::now();
    let day = now.format("%Y-%m-%d").to_string();
    let group = key(rel);
    let dir = private_dir(&folder(root, &day)?.join(&group))?;
    let name = format!("{}-{}.md", now.format("%H-%M-%S"), unique_id());
    write_new(&dir.join(&name), content.as_bytes())
        .map_err(|e| ui_msg!("writeBackupFailed", "err" => e))?;
    Ok(format!("{BASE}/{day}/{group}/{name}"))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupEntry {
    path: String,
    day: String,
    name: String,
    legacy: bool,
    previous: bool,
}

fn safe_dir(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(m) if is_link(&m) => Err(ui_msg!("backupOnly")),
        Ok(m) => Ok(m.is_dir()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

fn list_dir(path: &Path) -> Result<Vec<fs::DirEntry>, String> {
    fs::read_dir(path)
        .and_then(|entries| entries.collect())
        .map_err(|e| e.to_string())
}

fn is_snapshot(path: &Path) -> bool {
    path.extension().is_some_and(|s| s == "md")
        && fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !is_link(&m))
}

fn is_key(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[tauri::command(async)]
pub(crate) fn list_backups(
    vault_root: String,
    doc_rel: Option<String>,
) -> Result<Vec<BackupEntry>, String> {
    let root = fs::canonicalize(vault_root).map_err(|e| e.to_string())?;
    let base = root.join(BASE);
    let mut out = Vec::new();
    if !safe_dir(&base)? {
        return Ok(out);
    }
    let filter = doc_rel.as_deref().map(key);
    let stem = doc_rel
        .as_deref()
        .and_then(|p| Path::new(p).file_stem())
        .and_then(|s| s.to_str());
    for entry in list_dir(&base)? {
        let day = entry.file_name().to_string_lossy().into_owned();
        if !safe_dir(&entry.path())? {
            continue;
        }
        if day == "previous" {
            if let Some(id) = &filter {
                let name = format!("{id}.md");
                if is_snapshot(&entry.path().join(&name)) {
                    out.push(BackupEntry {
                        path: format!("{BASE}/previous/{name}"),
                        day,
                        name,
                        legacy: false,
                        previous: true,
                    });
                }
            }
            continue;
        }
        if chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").is_err() {
            continue;
        }
        for item in list_dir(&entry.path())? {
            let name = item.file_name().to_string_lossy().into_owned();
            if is_key(&name)
                && filter.as_ref().is_none_or(|f| f == &name)
                && safe_dir(&item.path())?
            {
                for file in list_dir(&item.path())? {
                    if !is_snapshot(&file.path()) {
                        continue;
                    }
                    let snapshot = file.file_name().to_string_lossy().into_owned();
                    out.push(BackupEntry {
                        path: format!("{BASE}/{day}/{name}/{snapshot}"),
                        day: day.clone(),
                        name: snapshot,
                        legacy: false,
                        previous: false,
                    });
                }
            } else if is_snapshot(&item.path()) {
                // 精确匹配旧 {stem}-HH-MM-SS.md，避免 a.md 混入 a-b.md 的快照。
                let Some((prefix, clock)) = name
                    .strip_suffix(".md")
                    .and_then(|s| s.len().checked_sub(8).and_then(|at| s.split_at_checked(at)))
                else {
                    continue;
                };
                let Some(prefix) = prefix.strip_suffix('-') else {
                    continue;
                };
                if chrono::NaiveTime::parse_from_str(clock, "%H-%M-%S").is_err()
                    || stem.is_some_and(|s| s != prefix)
                {
                    continue;
                }
                out.push(BackupEntry {
                    path: format!("{BASE}/{day}/{name}"),
                    day: day.clone(),
                    name,
                    legacy: true,
                    previous: false,
                });
            }
        }
    }
    out.sort_by(|a, b| {
        b.previous
            .cmp(&a.previous)
            .then_with(|| b.day.cmp(&a.day))
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(out)
}

#[tauri::command(async)]
pub(crate) fn read_backup(vault_root: String, backup_rel: String) -> Result<String, String> {
    let root = fs::canonicalize(vault_root).map_err(|e| e.to_string())?;
    let mut path = root.clone();
    if !backup_rel.starts_with(".notelume-backup/") {
        return Err(ui_msg!("backupOnly"));
    }
    validate_rel(&backup_rel)?;
    for part in backup_rel.split('/') {
        path.push(part);
        if is_link(&fs::symlink_metadata(&path).map_err(|e| e.to_string())?) {
            return Err(ui_msg!("backupOnly"));
        }
    }
    let abs = crate::ensure_inside_root(&root, &path)?;
    fs::read_to_string(abs).map_err(|e| ui_msg!("readBackupFailed", "err" => e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_history_uses_full_paths_and_never_clobbers_the_same_second() {
        let dir = crate::tests::temp_case("note-history");
        let root = dir.to_string_lossy().to_string();
        let add = |path: &str, content: &str| {
            backup_write(
                root.clone(),
                BackupArgs {
                    path: path.into(),
                    content: content.into(),
                },
            )
            .unwrap()
        };
        let a = add("sub/README.md", "first");
        let b = add("other/README.md", "second");
        let c = add("sub/README.md", "third");
        assert_ne!(a, b);
        assert_ne!(a, c);
        for (id, want) in [(&a, "first"), (&b, "second"), (&c, "third")] {
            assert_eq!(read_backup(root.clone(), id.clone()).unwrap(), want);
        }
        let old = folder(&dir, "2020-01-02").unwrap();
        fs::write(old.join("README-00-00-00.md"), "legacy").unwrap();
        fs::write(old.join("README-extra-00-00-00.md"), "other name").unwrap();
        fs::write(old.join("README-88-99-99.md"), "not a snapshot").unwrap();
        save_previous(&dir, "sub/README.md", "prior").unwrap();
        let entries = list_backups(root.clone(), Some("sub/README.md".into())).unwrap();
        assert_eq!(entries.len(), 4);
        assert!(entries[0].previous);
        assert_eq!(entries.iter().filter(|e| e.legacy).count(), 1);
        assert!(!entries.iter().any(|e| e.path == b));
        assert!(entries.iter().any(|e| e.path == a));
        assert_eq!(
            list_backups(root, Some("other/README.md".into()))
                .unwrap()
                .len(),
            2
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
