//! 普通笔记草稿放在应用本地目录，独立于库、Git 和云同步。每次装载文档都使用新的随机 ID。
//! 由 OS 文件锁区分正在编辑的草稿和中断后可恢复的草稿，不能凭进程号或时间猜测。
use crate::note_storage::{
    digest, is_link, local_dir, private_dir, valid_id, validate_rel, Staged,
};
use crate::ui_msg;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

#[derive(Default)]
pub(crate) struct DraftLeases(Mutex<HashMap<String, (String, File)>>);

fn validate_draft_path(rel: &str) -> Result<(), String> {
    // Only the Harmony recovery UI can make exclusive copies of canvas drafts.
    // Keep the shared Markdown storage and history validators unchanged.
    #[cfg(target_env = "ohos")]
    if crate::vault::is_canvas_path(rel) {
        return Ok(());
    }
    validate_rel(rel)
}

// 操作随草稿一并替换，进程异常退出后可按目标摘要判断写入到了哪一步。
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Attempt {
    id: String,
    root_id: String,
    expected: Option<String>,
    replacement: Option<String>,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Operation {
    id: String,
    root_id: String,
    expected: Option<String>,
    target_revision: String,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    id: String,
    vault_root: String,
    path: String,
    base_revision: String,
    content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    operation: Option<Operation>,
    #[serde(default)]
    updated_at: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftInfo {
    id: String,
    vault_root: String,
    path: String,
    updated_at: i64,
    token: String,
}

#[derive(Serialize, Default)]
pub(crate) struct DraftList {
    items: Vec<DraftInfo>,
    unreadable: usize,
}

fn paths(dir: &Path, id: &str) -> Result<(PathBuf, PathBuf), String> {
    if !valid_id(id) {
        return Err(ui_msg!("badFilePath"));
    }
    Ok((
        dir.join(format!("{id}.json")),
        dir.join(format!("{id}.lock")),
    ))
}

fn try_lease(path: &Path, shared: bool) -> Result<Option<File>, String> {
    if fs::symlink_metadata(path).is_ok_and(|meta| is_link(&meta) || !meta.is_file()) {
        return Err(ui_msg!("badFilePath"));
    }
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|e| e.to_string())?;
    // 列表和预览可以并存。独占锁只给活跃编辑会话和经过确认的删除操作。
    let result = if shared {
        file.try_lock_shared()
    } else {
        file.try_lock()
    };
    match result {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

impl DraftLeases {
    pub(crate) fn release_window(&self, owner: &str) {
        if let Ok(mut leases) = self.0.lock() {
            leases.retain(|_, (window, _)| window != owner);
        }
    }

    fn write(&self, dir: &Path, owner: &str, mut draft: Draft) -> Result<i64, String> {
        validate_draft_path(&draft.path)?;
        if !Path::new(&draft.vault_root).is_absolute() {
            return Err(ui_msg!("badFilePath"));
        }
        let (path, lock) = paths(dir, &draft.id)?;
        draft.updated_at = chrono::Utc::now().timestamp_millis();
        let bytes = serde_json::to_vec(&draft).map_err(|e| e.to_string())?;
        let mut leases = self.0.lock().map_err(|e| e.to_string())?;
        if let Some((label, _)) = leases.get(&draft.id) {
            if label != owner {
                return Err(ui_msg!("draftBusy"));
            }
        } else {
            let lease = try_lease(&lock, false)?.ok_or_else(|| ui_msg!("draftBusy"))?;
            // 已经归档或崩溃留下的版本只能经恢复页处理，新会话不能接管其 ID。
            if path.try_exists().map_err(|e| e.to_string())? {
                return Err(ui_msg!("draftBusy"));
            }
            leases.insert(draft.id.clone(), (owner.to_owned(), lease));
        }
        Staged::new(&path, &bytes)
            .and_then(|tmp| tmp.replace(&path))
            .map_err(|e| e.to_string())?;
        Ok(draft.updated_at)
    }

    fn finish(&self, dir: &Path, owner: &str, id: &str, keep: bool) -> Result<(), String> {
        let (path, lock) = paths(dir, id)?;
        let mut leases = self.0.lock().map_err(|e| e.to_string())?;
        let Some((label, _)) = leases.get(id) else {
            return Ok(());
        };
        if label != owner {
            return Err(ui_msg!("draftBusy"));
        }
        // 清理失败时也释放本窗口占用，留下的完整记录仍可从恢复列表取回。
        let lease = leases.remove(id);
        if !keep {
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        drop(lease);
        if !keep {
            let _ = fs::remove_file(lock);
        }
        Ok(())
    }
}

fn read_record(path: &Path, id: &str) -> Result<(Draft, String), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || is_link(&meta) {
        return Err(ui_msg!("badFilePath"));
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let draft: Draft = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if draft.id != id || !Path::new(&draft.vault_root).is_absolute() {
        return Err(ui_msg!("badFilePath"));
    }
    validate_draft_path(&draft.path)?;
    Ok((draft, digest(&bytes)))
}

fn list(dir: &Path) -> Result<DraftList, String> {
    let mut result = DraftList::default();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if !path.extension().is_some_and(|s| s == "json") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| valid_id(s))
        else {
            result.unreadable += 1;
            continue;
        };
        let (_, lock) = paths(dir, id)?;
        let _lease = match try_lease(&lock, true) {
            Ok(Some(file)) => file,
            Ok(None) => continue,
            Err(_) => {
                result.unreadable += 1;
                continue;
            }
        };
        match read_record(&path, id) {
            Ok((draft, token)) => result.items.push(DraftInfo {
                id: draft.id,
                vault_root: draft.vault_root,
                path: draft.path,
                updated_at: draft.updated_at,
                token,
            }),
            Err(_) => result.unreadable += 1,
        }
    }
    result
        .items
        .sort_by_key(|d| std::cmp::Reverse(d.updated_at));
    Ok(result)
}

// 仅处理列表中看过的那一份。其他进程仍在编辑、记录被改过或已移走时都需要刷新。
fn recovered(dir: &Path, id: &str, token: &str, forget: bool) -> Result<Draft, String> {
    let (path, lock) = paths(dir, id)?;
    let lease = try_lease(&lock, !forget)?.ok_or_else(|| ui_msg!("draftBusy"))?;
    let (draft, actual) = match read_record(&path, id) {
        Ok(record) => record,
        Err(error) => {
            drop(lease);
            return Err(error);
        }
    };
    if actual != token {
        drop(lease);
        return Err(ui_msg!("draftBusy"));
    }
    if forget {
        fs::remove_file(path).map_err(|e| e.to_string())?;
        drop(lease);
        let _ = fs::remove_file(lock);
    } else {
        // Release the OS lock before returning the record. Keeping this
        // explicit avoids a short-lived lock window between consecutive
        // recovery actions on CI and on fast restart paths.
        drop(lease);
    }
    Ok(draft)
}

fn drafts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    private_dir(&local_dir(app)?.join("drafts"))
}

fn prepare(mut draft: Draft, attempt: Option<Attempt>) -> Result<Draft, String> {
    draft.operation = match attempt {
        Some(op) if valid_id(&op.id) => Some(Operation {
            id: op.id,
            root_id: op.root_id,
            expected: op.expected,
            target_revision: digest(
                op.replacement
                    .as_deref()
                    .unwrap_or(&draft.content)
                    .as_bytes(),
            ),
        }),
        Some(_) => return Err(ui_msg!("badFilePath")),
        None => None,
    };
    Ok(draft)
}

#[tauri::command(async)]
pub(crate) fn write_note_draft(
    window: tauri::Window,
    draft: Draft,
    attempt: Option<Attempt>,
) -> Result<i64, String> {
    let draft = prepare(draft, attempt)?;
    window
        .state::<DraftLeases>()
        .write(&drafts_dir(window.app_handle())?, window.label(), draft)
}

#[tauri::command(async)]
pub(crate) fn finish_note_draft(
    window: tauri::Window,
    id: String,
    keep: bool,
) -> Result<(), String> {
    window.state::<DraftLeases>().finish(
        &drafts_dir(window.app_handle())?,
        window.label(),
        &id,
        keep,
    )
}

#[tauri::command(async)]
pub(crate) fn list_note_drafts(app: tauri::AppHandle) -> Result<DraftList, String> {
    list(&drafts_dir(&app)?)
}

#[tauri::command(async)]
pub(crate) fn read_note_draft(
    app: tauri::AppHandle,
    id: String,
    token: String,
) -> Result<Draft, String> {
    recovered(&drafts_dir(&app)?, &id, &token, false)
}

#[tauri::command(async)]
pub(crate) fn forget_note_draft(
    app: tauri::AppHandle,
    id: String,
    token: String,
) -> Result<(), String> {
    recovered(&drafts_dir(&app)?, &id, &token, true).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abrupt_exit_before_and_after_replace_preserves_draft_and_verifiable_disk_version() {
        use crate::note_storage::{read_note_with_version, save_with_replace};
        use serde_json::{from_value, json, to_value};
        use std::process::{self, Command, Stdio};
        const CHILD: &str = "NL_M01_INTERRUPT";
        let draft_id = "d".repeat(32);
        let operation = "c".repeat(32);
        let path = "README.md";
        let before = "base\r\n";
        let after = "\u{feff}最后一行\r\n";
        if let Ok(input) = std::env::var(CHILD) {
            let (name, phase) = input.split_once('/').unwrap();
            assert!(name
                .strip_prefix("notelume-m01-interrupt-")
                .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())));
            let home = std::env::temp_dir().join(name);
            let vault = home.join("vault").display().to_string();
            let read =
                to_value(read_note_with_version(vault.clone(), path.into()).unwrap()).unwrap();
            let draft = from_value(json!({
                "id":draft_id, "vaultRoot":vault, "path":path,
                "baseRevision":read["revision"], "content":after
            }))
            .unwrap();
            let attempt = from_value(json!({
                "id":operation, "rootId":read["rootId"], "expected":read["revision"]
            }))
            .unwrap();
            let active = DraftLeases::default();
            active
                .write(
                    &home.join("drafts"),
                    "main",
                    prepare(draft, Some(attempt)).unwrap(),
                )
                .unwrap();
            let write = from_value(json!({
                "operationId":operation, "rootId":read["rootId"], "expected":read["revision"],
                "path":path, "content":after, "mode":"update"
            }))
            .unwrap();
            save_with_replace(&home, &vault, write, |staged, target| {
                if phase == "after" {
                    staged.replace(target).unwrap()
                }
                // 模拟宿主突然终止，跳过正常清理、读回确认和释放草稿的代码。
                process::exit(73)
            })
            .unwrap();
            panic!("did not reach replacement");
        }
        for phase in ["before", "after"] {
            let home = crate::tests::temp_case("m01-interrupt");
            let vault = private_dir(&home.join("vault")).unwrap();
            let drafts = private_dir(&home.join("drafts")).unwrap();
            fs::write(vault.join(path), before).unwrap();
            let status = Command::new(std::env::current_exe().unwrap())
                .args(["--exact","note_recovery::tests::abrupt_exit_before_and_after_replace_preserves_draft_and_verifiable_disk_version"])
                .env(CHILD,format!("{}/{phase}",home.file_name().unwrap().to_str().unwrap()))
                .stdout(Stdio::null()).status().unwrap();
            assert_eq!(status.code(), Some(73));
            let records = list(&drafts).unwrap();
            assert_eq!(records.items.len(), 1);
            let draft = recovered(&drafts, &draft_id, &records.items[0].token, false).unwrap();
            assert_eq!(draft.content, after);
            let op = draft.operation.unwrap();
            assert_eq!(op.id, operation);
            let raw = fs::read(vault.join(path)).unwrap();
            if phase == "after" {
                assert_eq!(digest(&raw), op.target_revision);
                assert_eq!(raw, after.as_bytes());
            } else {
                assert_eq!(Some(digest(&raw)), op.expected);
                assert_eq!(raw, before.as_bytes());
                assert_eq!(
                    fs::read(vault.join(format!(".nl-{}.tmp", op.id))).unwrap(),
                    after.as_bytes()
                );
            }
            let backup = vault
                .join(".notelume-backup/previous")
                .join(format!("{}.md", digest(path.as_bytes())));
            assert_eq!(fs::read(backup).unwrap(), before.as_bytes());
            fs::remove_dir_all(home).unwrap();
        }
    }

    #[test]
    fn drafts_survive_restart_and_never_expose_live_sessions_or_delete_a_newer_record() {
        let dir = crate::tests::temp_case("m01-drafts");
        let vault = crate::tests::temp_case("m01-vault");
        let draft = |id: &str, text: &str| Draft {
            id: id.to_owned(),
            vault_root: vault.display().to_string(),
            path: "notes/a.md".into(),
            base_revision: "v1".into(),
            content: text.into(),
            operation: None,
            updated_at: 0,
        };
        let id = "a".repeat(32);
        let other = "b".repeat(32);
        let active = DraftLeases::default();
        active.write(&dir, "A", draft(&id, "first")).unwrap();
        active.write(&dir, "A", draft(&id, "latest")).unwrap();
        assert!(active.write(&dir, "B", draft(&id, "replaced")).is_err());
        assert!(active.finish(&dir, "B", &id, false).is_err());
        assert!(DraftLeases::default()
            .write(&dir, "A", draft(&id, "other"))
            .is_err());
        active.write(&dir, "B", draft(&other, "discard")).unwrap();
        assert!(list(&dir).unwrap().items.is_empty());
        active.finish(&dir, "B", &other, false).unwrap();
        assert!(fs::read_dir(&vault).unwrap().next().is_none());
        drop(active);
        let entries = list(&dir).unwrap().items;
        assert_eq!(entries.len(), 1);
        let token = &entries[0].token;
        // 两个窗口可以同时查看归档记录。读锁不能让另一端误以为草稿还在编辑。
        {
            let other_reader = File::open(dir.join(format!("{id}.lock"))).unwrap();
            other_reader.try_lock_shared().unwrap();
            assert_eq!(list(&dir).unwrap().items.len(), 1);
            assert_eq!(
                recovered(&dir, &id, token, false).unwrap().content,
                "latest"
            );
            assert!(recovered(&dir, &id, token, true).is_err());
        }
        assert_eq!(
            recovered(&dir, &id, token, false).unwrap().content,
            "latest"
        );
        assert!(recovered(&dir, &id, "wrong token", true).is_err());
        assert!(recovered(&dir, "../note", token, true).is_err());
        let state = DraftLeases::default();
        assert!(state.write(&dir, "A", draft(&id, "new")).is_err());
        recovered(&dir, &id, token, true).unwrap();
        assert!(list(&dir).unwrap().items.is_empty());
        state.write(&dir, "A", draft(&other, "reload")).unwrap();
        state.finish(&dir, "A", &other, true).unwrap();
        assert_eq!(list(&dir).unwrap().items.len(), 1);
        fs::write(dir.join(format!("{other}.json")), "{").unwrap();
        assert_eq!(list(&dir).unwrap().unreadable, 1);
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&vault).unwrap();
    }
}
