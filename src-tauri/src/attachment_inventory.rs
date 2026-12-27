//! 清理需要完整的引用清单，不能复用允许截断、忽略错误的侧栏文件树。
use crate::{is_canvas, is_image, is_md, move_to_trash, ui_msg, SKIP_DIRS};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub(crate) struct InventoryFile {
    path: String,
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    stamp: Option<String>,
}

fn safe_metadata(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| ui_msg!("readFileFailed", "path" => path.display(), "err" => e))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // 目录联接和其他重解析点也可能将遍历引向另一个根或形成环。
        if meta.file_attributes() & 0x400 != 0 {
            return Err(ui_msg!("attachmentLink", "path" => path.display()));
        }
    }
    if meta.is_symlink() || !(meta.is_file() || meta.is_dir()) {
        return Err(ui_msg!("attachmentLink", "path" => path.display()));
    }
    Ok(meta)
}

fn visible(name: &str) -> bool {
    !name.starts_with('.') && !SKIP_DIRS.contains(&name)
}

fn file_stamp(meta: &fs::Metadata) -> Result<String, String> {
    let modified = meta.modified().map_err(|e| e.to_string())?;
    Ok(format!("{}:{modified:?}", meta.len()))
}

fn inventory(root: &Path) -> Result<Vec<InventoryFile>, String> {
    let mut pending = vec![(root.to_path_buf(), String::new(), true)];
    let mut files = Vec::new();
    while let Some((dir, prefix, show_images)) = pending.pop() {
        let dir_err =
            |e: std::io::Error| ui_msg!("readDirFailed", "path" => dir.display(), "err" => e);
        for item in fs::read_dir(&dir).map_err(dir_err)? {
            let entry = item.map_err(dir_err)?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| ui_msg!("badFilePath"))?;
            if matches!(name.as_str(), ".git" | ".trash" | ".notelume-backup") {
                continue;
            }
            // JS 用 / 表示层级，无法无损往返的名字不允许进入清单。
            if name.contains('\\') {
                return Err(ui_msg!("badFilePath"));
            }
            let path = format!("{prefix}{name}");
            let meta = safe_metadata(&entry.path())?;
            let show = show_images && visible(&name);
            if meta.is_dir() {
                pending.push((entry.path(), format!("{path}/"), show));
            } else if is_md(&name) || is_canvas(&name) {
                files.push(InventoryFile {
                    path,
                    kind: "file",
                    stamp: None,
                });
            } else if show && is_image(&name) {
                files.push(InventoryFile {
                    path,
                    kind: "file",
                    stamp: Some(file_stamp(&meta)?),
                });
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

#[tauri::command]
pub(crate) async fn scan_attachment_files(
    vault_root: String,
) -> Result<Vec<InventoryFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(vault_root).map_err(|e| e.to_string())?;
        inventory(&root)
    })
    .await
    .map_err(|e| e.to_string())?
}

// 移入回收站前再检查文件类型与扫描时的元数据，不能复用允许删除目录的通用命令。
fn checked_image(root: &Path, rel: &str, stamp: &str) -> Result<PathBuf, String> {
    if !is_image(rel) || rel.contains(['\\', ':']) {
        return Err(ui_msg!("badFilePath"));
    }
    let mut path = root.to_owned();
    let mut parts = rel.split('/').peekable();
    while let Some(part) = parts.next() {
        if part.is_empty() || !visible(part) {
            return Err(ui_msg!("badFilePath"));
        }
        path.push(part);
        let meta = safe_metadata(&path)?;
        if parts.peek().is_some() {
            if !meta.is_dir() {
                return Err(ui_msg!("badFilePath"));
            }
        } else if !meta.is_file() || file_stamp(&meta)? != stamp {
            return Err(ui_msg!("badFilePath"));
        }
    }
    crate::ensure_inside_root(root, &path)
}

#[tauri::command]
pub(crate) fn trash_attachment(
    vault_root: String,
    path: String,
    stamp: String,
) -> Result<(), String> {
    let root = fs::canonicalize(vault_root).map_err(|e| e.to_string())?;
    move_to_trash(&checked_image(&root, &path, &stamp)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventory_finds_deep_and_hidden_references_without_proposing_hidden_images() {
        let tmp = crate::tests::temp_case("attachment-inventory");
        let root = fs::canonicalize(&tmp).unwrap();
        let deep = root.join("a/".repeat(15));
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("note.MARKDOWN"), "![](asset.png)").unwrap();
        fs::write(root.join("asset.png"), "abc").unwrap();
        fs::write(root.join(".private.md"), "![](asset.png)").unwrap();
        fs::write(root.join(".hidden.png"), "hidden").unwrap();
        fs::write(root.join("board.canvas"), "{}").unwrap();
        fs::create_dir(root.join(".notelume-backup")).unwrap();
        fs::write(root.join(".notelume-backup/old.md"), "history").unwrap();
        let files = inventory(&root).unwrap();
        assert_eq!(files.len(), 4);
        assert!(files.iter().any(|f| f.path.ends_with("note.MARKDOWN")));
        assert!(files.iter().any(|f| f.path == ".private.md"));
        assert!(files.iter().any(|f| f.path == "board.canvas"));
        let image = files.iter().find(|f| f.path == "asset.png").unwrap();
        let stamp = image.stamp.as_deref().unwrap();
        assert!(checked_image(&root, "asset.png", stamp).is_ok());
        fs::write(root.join("asset.png"), "replacement").unwrap();
        assert!(checked_image(&root, "asset.png", stamp).is_err());
        fs::create_dir(root.join("folder.png")).unwrap();
        for rel in [
            "../asset.png",
            "folder.png",
            "board.canvas",
            ".hidden.png",
            "/asset.png",
        ] {
            assert!(checked_image(&root, rel, stamp).is_err());
        }
        assert!(inventory(&root.join("missing")).is_err());
        fs::remove_dir_all(tmp).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn inventory_rejects_directory_links() {
        let tmp = crate::tests::temp_case("attachment-link");
        std::os::unix::fs::symlink(&tmp, tmp.join("loop")).unwrap();
        assert!(inventory(&tmp).is_err());
        fs::remove_dir_all(tmp).unwrap();
    }
}
