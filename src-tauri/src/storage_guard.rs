//! 今日速记与设置文件的跨实例写入保护。锁文件独立于被原子替换的目标。
use crate::{atomic_write, ui_msg};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

pub(crate) fn lock_file(path: &Path) -> Result<File, String> {
    wait_for_lock(open_lock_file(path)?, false)
}

pub(crate) fn open_lock_file(path: &Path) -> Result<File, String> {
    if fs::symlink_metadata(path).is_ok_and(|m| crate::note_storage::is_link(&m) || !m.is_file()) {
        return Err(ui_msg!("badFilePath"));
    }
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| e.to_string())
}

fn wait_for_lock(file: File, shared: bool) -> Result<File, String> {
    // 锁被外部程序长期占用时返回可重试的错误，避免无限等待。
    let start = std::time::Instant::now();
    loop {
        let result = if shared {
            file.try_lock_shared()
        } else {
            file.try_lock()
        };
        match result {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if start.elapsed().as_millis() < 500 => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(file) // 整个读改写区间持有同一个句柄，离开作用域自动解锁。
}

fn daily_path(root: &str, name: &str) -> Result<PathBuf, String> {
    if !Path::new(root).is_absolute()
        || name.contains(['/', '\\', ':'])
        || !name.ends_with(".md")
        || name.starts_with('.')
    {
        return Err(ui_msg!("badFilePath"));
    }
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err(ui_msg!("vaultNotDir"));
    }
    Ok(root.join(name))
}

// 不跟随链接（包括悬空链接），也不能把解码失败、目录和权限错误当成文件缺失。
fn read_daily(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() || crate::note_storage::is_link(&meta) => {
            Err(ui_msg!("badFilePath"))
        }
        Ok(_) => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| ui_msg!("readFailed", "err" => e)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(ui_msg!("readFailed", "err" => e)),
    }
}

pub(crate) fn daily_reader(target: &Path) -> Result<Option<File>, String> {
    let path = target.with_file_name(".notelume-daily.lock");
    match fs::symlink_metadata(&path) {
        Ok(m) if crate::note_storage::is_link(&m) || !m.is_file() => Err(ui_msg!("badFilePath")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
        Ok(_) => wait_for_lock(File::open(path).map_err(|e| e.to_string())?, true).map(Some),
    }
}

#[tauri::command(async)]
pub(crate) fn open_daily_note(
    vault_root: String,
    path: String,
    seed: String,
) -> Result<String, String> {
    let target = daily_path(&vault_root, &path)?;
    let lock_path = target.with_file_name(".notelume-daily.lock");
    if target.try_exists().map_err(|e| e.to_string())? {
        // 排他创建会先出现空文件，写入者已先持有锁。已有文件只取读锁，不要求目录可写。
        let _reader = daily_reader(&target)?;
        return read_daily(&target)?.ok_or_else(|| ui_msg!("fileNotFound", "path" => path));
    }
    let _lock = lock_file(&lock_path)?;
    let mut file = match File::create_new(&target) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            return read_daily(&target)?.ok_or_else(|| ui_msg!("fileNotFound", "path" => path));
        }
        Err(e) => return Err(ui_msg!("writeFailed", "path" => path, "err" => e)),
    };
    file.write_all(seed.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| ui_msg!("writeFailed", "path" => path, "err" => e))?;
    Ok(seed)
}

/// false 表示基线不再匹配（包括文件已被删除）。调用方保留未保存的输入。
#[tauri::command(async)]
pub(crate) fn save_daily_note(
    app: tauri::AppHandle,
    vault_root: String,
    path: String,
    expected: String,
    content: String,
) -> Result<bool, String> {
    save_daily_at(
        &crate::note_storage::local_dir(&app)?,
        vault_root,
        path,
        expected,
        content,
    )
}

fn save_daily_at(
    local: &Path,
    vault_root: String,
    path: String,
    expected: String,
    content: String,
) -> Result<bool, String> {
    let target = daily_path(&vault_root, &path)?;
    let _target_lock = crate::note_storage::lock_target(local, &target)?;
    let _lock = lock_file(&target.with_file_name(".notelume-daily.lock"))?;
    let current = read_daily(&target)?;
    if current.as_deref() == Some(&content) {
        return Ok(true);
    }
    if current.as_deref() != Some(&expected) {
        return Ok(false);
    }
    atomic_write(&target, |tmp| fs::write(tmp, content))
        .map_err(|e| ui_msg!("saveFailed", "path" => path, "err" => e))?;
    Ok(true)
}

/// 仅真正缺失时允许首次创建。无效 JSON、错误的文档类型和读取失败均不覆盖。
pub(crate) fn read_settings(path: &Path) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(text) => {
            let doc: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            if !doc.is_object() {
                return Err("settings.json must contain a JSON object".into());
            }
            Ok(doc)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Deserialize)]
pub(crate) struct SettingChange {
    path: Vec<String>,
    #[serde(default)]
    remove: bool,
    #[serde(default)]
    value: Value,
}

fn patch_settings(path: &Path, changes: Vec<SettingChange>) -> Result<(), String> {
    if changes.is_empty() {
        return Ok(());
    }
    let parent = path.parent().ok_or_else(|| ui_msg!("badFilePath"))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let _lock = lock_file(&path.with_extension("json.lock"))?;
    let mut doc = read_settings(path)?;
    if doc.is_null() {
        doc = json!({});
    }
    'change: for change in changes {
        let (leaf, parents) = change.path.split_last().ok_or("Empty settings path")?;
        let mut cursor = &mut doc;
        for key in parents {
            // 删除一条已经不存在的路径时，不能顺便创建空对象或替换别的值。
            if change.remove && !cursor.get(key).is_some_and(Value::is_object) {
                continue 'change;
            }
            if !cursor.get(key).is_some_and(Value::is_object) {
                cursor[key] = json!({});
            }
            cursor = &mut cursor[key];
        }
        if change.remove {
            cursor.as_object_mut().unwrap().remove(leaf);
        } else {
            cursor[leaf] = change.value;
        }
    }
    let bytes = serde_json::to_vec_pretty(&doc).map_err(|e| e.to_string())?;
    atomic_write(path, |tmp| fs::write(tmp, bytes)).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn patch_settings_json(
    app: tauri::AppHandle,
    changes: Vec<SettingChange>,
) -> Result<(), String> {
    let path = crate::settings_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || patch_settings(&path, changes))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("notelume-{tag}-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        root
    }

    #[test]
    fn daily_reader_waits_for_new_file_contents() {
        let root = temp_dir("daily-opening");
        let lock = lock_file(&root.join(".notelume-daily.lock")).unwrap();
        let mut file = File::create_new(root.join("today.md")).unwrap();
        let vault = root.display().to_string();
        let reader =
            thread::spawn(move || open_daily_note(vault, "today.md".into(), "other".into()));
        // 模拟另一个进程排他创建后，模板尚未写完的时间窗。
        thread::sleep(std::time::Duration::from_millis(50));
        file.write_all(b"complete").unwrap();
        drop(file);
        drop(lock);
        assert_eq!(reader.join().unwrap().unwrap(), "complete");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn two_processes_share_creation_conflict_and_settings_locks() {
        // 同一个测试二进制分别扮演两个应用进程，所有数据仅写入父进程的临时目录。
        const PARENT: &str = "NOTELUME_STORAGE_TEST_PARENT";
        const NAME: &str = "NOTELUME_STORAGE_TEST_WRITER";
        if let Ok(parent) = std::env::var(PARENT) {
            let pid = parent.parse::<u32>().unwrap();
            let root = std::env::temp_dir().join(format!("notelume-storage-processes-{pid}"));
            let writer = std::env::var(NAME).unwrap();
            let other = if writer == "one" { "two" } else { "one" };
            assert!(matches!(writer.as_str(), "one" | "two"));
            fs::write(root.join(format!("{writer}.ready")), []).unwrap();
            let start = std::time::Instant::now();
            while !root.join(format!("{other}.ready")).exists() {
                assert!(
                    start.elapsed().as_secs() < 15,
                    "second process did not start"
                );
                thread::sleep(std::time::Duration::from_millis(5));
            }
            let vault = root.display().to_string();
            let seed = open_daily_note(vault.clone(), "new.md".into(), writer.clone()).unwrap();
            let won = save_daily_at(
                &root,
                vault,
                "today.md".into(),
                "before".into(),
                writer.clone(),
            )
            .unwrap();
            fs::write(
                root.join(format!("{writer}.result")),
                format!("{seed}/{won}"),
            )
            .unwrap();
            for n in 1..=5 {
                let changes = json!([{"path":["appearance",writer],"value":n}]);
                patch_settings(
                    &root.join("settings.json"),
                    serde_json::from_value(changes).unwrap(),
                )
                .unwrap();
            }
            return;
        }

        let root = temp_dir("storage-processes");
        fs::write(root.join("today.md"), "before").unwrap();
        let mut children = ["one", "two"].map(|writer| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "storage_guard::tests::two_processes_share_creation_conflict_and_settings_locks"])
                .env(PARENT, std::process::id().to_string())
                .env(NAME, writer)
                .stdout(std::process::Stdio::null())
                .spawn().unwrap()
        });
        let statuses = children.each_mut().map(|child| child.wait().unwrap());
        assert!(statuses.iter().all(|s| s.success()));
        let seed = fs::read_to_string(root.join("new.md")).unwrap();
        let winner = fs::read_to_string(root.join("today.md")).unwrap();
        assert!(matches!(seed.as_str(), "one" | "two"));
        assert!(matches!(winner.as_str(), "one" | "two"));
        for writer in ["one", "two"] {
            let actual = fs::read_to_string(root.join(format!("{writer}.result"))).unwrap();
            assert_eq!(actual, format!("{seed}/{}", writer == winner));
        }
        assert_eq!(
            read_settings(&root.join("settings.json")).unwrap(),
            json!({"appearance":{"one":5,"two":5}})
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn settings_concurrent_patches_preserve_other_keys_and_allow_removal() {
        let root = temp_dir("settings-race");
        let path = root.join("settings.json");
        let apply = |changes: Value| {
            patch_settings(&path, serde_json::from_value(changes).unwrap()).unwrap();
        };
        assert!(read_settings(&path).unwrap().is_null());
        apply(json!([{"path":["keep"], "value":7}, {"path":["gone"], "value":true}]));
        thread::scope(|s| {
            s.spawn(|| apply(json!([{"path":["appearance", "theme"], "value":"dark"}])));
            s.spawn(|| apply(json!([{"path":["appearance", "size"], "value":16}])));
            s.spawn(|| {
                apply(json!([{"path":["gone"], "remove":true}, {"path":["list"], "value":[1,2]}]))
            });
        });
        apply(json!([{"path":["nil"], "value":null}, {"path":["keep","gone"], "remove":true}]));
        assert_eq!(
            read_settings(&path).unwrap(),
            json!({
                "appearance":{"theme":"dark","size":16}, "keep":7, "nil":null, "list":[1,2]
            })
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn settings_invalid_original_is_never_replaced() {
        let root = temp_dir("settings-invalid");
        let path = root.join("settings.json");
        for bad in ["{", "null", "[]", "false"] {
            fs::write(&path, bad).unwrap();
            let changes = serde_json::from_value(json!([{"path":["key"], "value":1}])).unwrap();
            assert!(patch_settings(&path, changes).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), bad);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn daily_preserves_unreadable_existing_and_rejects_invalid_paths() {
        let root = temp_dir("daily-fail");
        let open = |name: &str| {
            open_daily_note(root.display().to_string(), name.into(), "template".into())
        };
        fs::write(root.join("bad.md"), [0xff, 0xfe]).unwrap();
        fs::create_dir(root.join("folder.md")).unwrap();
        for name in [
            "bad.md",
            "folder.md",
            "../out.md",
            r"..\out.md",
            "/out.md",
            "a:b.md",
            "x.json",
        ] {
            assert!(open(name).is_err());
        }
        assert_eq!(fs::read(root.join("bad.md")).unwrap(), [0xff, 0xfe]);
        fs::write(root.join("empty.md"), "").unwrap();
        assert_eq!(open("empty.md").unwrap(), "");
        assert_eq!(open("today.md").unwrap(), "template");
        fs::write(root.join("today.md"), "existing").unwrap();
        assert_eq!(open("today.md").unwrap(), "existing");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn daily_only_one_writer_can_replace_the_same_baseline() {
        let root = temp_dir("daily-race");
        let target = root.join("today.md");
        fs::write(&target, "old").unwrap();
        let save = |text: &str| {
            save_daily_at(
                &root,
                root.display().to_string(),
                "today.md".into(),
                "old".into(),
                text.into(),
            )
            .unwrap()
        };
        thread::scope(|s| {
            let first = s.spawn(|| save("first"));
            let second = s.spawn(|| save("second"));
            assert_ne!(first.join().unwrap(), second.join().unwrap());
        });
        let winner = fs::read_to_string(&target).unwrap();
        assert!(winner == "first" || winner == "second");
        assert!(save(&winner));
        fs::remove_file(&target).unwrap();
        assert!(!save("third"));
        assert!(!target.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
