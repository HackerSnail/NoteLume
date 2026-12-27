//! 桌面 Markdown 的条件保存。版本取自一次读取的原始字节，不能用 mtime 或长度代替。
use crate::{is_md, note_history, storage_guard::lock_file, ui_msg};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

// 相同的绝对目标从库、单文件或速记入口打开时共用一把锁。
pub(super) fn lock_target(local: &Path, target: &Path) -> Result<File, String> {
    let canonical = fs::canonicalize(target).unwrap_or_else(|_| target.to_owned());
    let key = scope(&canonical)?;
    let locks = private_dir(&local.join("locks"))?;
    lock_file(&locks.join(format!("{}.lock", &key[..2])))
}

pub(super) fn unique_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "{ns:032x}-{:08x}-{:016x}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

pub(super) fn local_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let home = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    private_dir(&home.join("note-recovery-v1"))
}

pub(super) fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

// 每次只向已验证的父目录追加一段。不能沿备份目录或文档父目录里的链接向外写。
pub(super) fn private_dir(path: &Path) -> Result<PathBuf, String> {
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    match builder.create(path) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(ui_msg!("createDirFailed", "err" => e)),
    }
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if is_link(&meta) || !meta.is_dir() {
        return Err(ui_msg!("badFilePath"));
    }
    Ok(path.to_owned())
}

fn valid_part(part: &str) -> bool {
    if matches!(part, "" | "." | "..") || part.contains(['\\', ':', '\0']) {
        return false;
    }
    #[cfg(windows)]
    {
        if part.ends_with([' ', '.'])
            || part.contains(['<', '>', '"', '|', '?', '*'])
            || part.chars().any(|c| c.is_ascii_control())
        {
            return false;
        }
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|s| {
                matches!(
                    s,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        }) {
            return false;
        }
    }
    true
}

pub(super) fn validate_rel(rel: &str) -> Result<(), String> {
    if !is_md(rel) || !rel.split('/').all(valid_part) {
        return Err(ui_msg!("badFilePath"));
    }
    Ok(())
}

fn root_path(vault: &str) -> Result<PathBuf, String> {
    if !Path::new(vault).is_absolute() {
        return Err(ui_msg!("badFilePath"));
    }
    let root = fs::canonicalize(vault)
        .map_err(|e| ui_msg!("readDirFailed", "path" => vault, "err" => e))?;
    if !root.is_dir() {
        return Err(ui_msg!("vaultNotDir"));
    }
    Ok(root)
}

fn scope(path: &Path) -> Result<String, String> {
    Ok(digest(
        path.to_str()
            .ok_or_else(|| ui_msg!("badFilePath"))?
            .as_bytes(),
    ))
}

fn checked_target(root: &Path, rel: &str, new_parents: bool) -> Result<PathBuf, String> {
    validate_rel(rel)?;
    let mut current = root.to_owned();
    let mut parts = rel.split('/');
    let name = parts.next_back().ok_or_else(|| ui_msg!("badFilePath"))?;
    for part in parts {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
            Ok(_) => return Err(ui_msg!("badFilePath")),
            Err(e) if e.kind() == ErrorKind::NotFound && new_parents => {
                private_dir(&current)?;
            }
            // 外部移动了整层目录时按目标缺失处理，绝不顺手重建。
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(root.join(rel)),
            Err(e) => return Err(e.to_string()),
        }
    }
    let dir = crate::ensure_inside_root(root, &current)?;
    Ok(dir.join(name))
}

fn load_file(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !is_link(&meta) => {}
        Ok(_) => return Err(ui_msg!("badFilePath")),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(ui_msg!("readFailed", "err" => e)),
    }
    fs::read_to_string(path)
        .map(Some)
        .map_err(|e| ui_msg!("readFailed", "err" => e))
}

/// 独占创建，避免覆盖另一个进程的临时文件。只有本次确实创建的文件才可清理。
pub(super) fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    if result.is_err() {
        drop(file);
        let _ = fs::remove_file(path);
    }
    result
}

pub(super) struct Staged(PathBuf);
impl Staged {
    pub(super) fn new(target: &Path, bytes: &[u8]) -> io::Result<Self> {
        Self::named(target, bytes, &unique_id())
    }

    fn named(target: &Path, bytes: &[u8], id: &str) -> io::Result<Self> {
        let tmp = target.with_file_name(format!(".nl-{id}.tmp"));
        write_new(&tmp, bytes)?;
        Ok(Self(tmp))
    }

    fn inherit_permissions(&self, path: &Path) -> io::Result<()> {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() || is_link(&meta) || meta.permissions().readonly() {
            return Err(ErrorKind::PermissionDenied.into());
        }
        fs::set_permissions(&self.0, meta.permissions())
    }

    pub(super) fn replace(mut self, target: &Path) -> io::Result<()> {
        fs::rename(&self.0, target)?;
        self.0.clear();
        Ok(())
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteRead {
    revision: String,
    root_id: String,
    content: String,
}

#[tauri::command(async)]
pub(crate) fn read_note_with_version(vault_root: String, path: String) -> Result<NoteRead, String> {
    let root = root_path(&vault_root)?;
    let target = checked_target(&root, &path, false)?;
    let _reader = crate::storage_guard::daily_reader(&target)?;
    let content = load_file(&target)?.ok_or_else(|| ui_msg!("fileNotFound", "path" => path))?;
    Ok(NoteRead {
        revision: digest(content.as_bytes()),
        root_id: scope(&root)?,
        content,
    })
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
enum WriteMode {
    Update,
    Replace,
    Recreate,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteWrite {
    path: String,
    root_id: String,
    operation_id: String,
    // 缺省的 Option 也是 None，不能把调用方忘传版本误当成主动重建。
    mode: WriteMode,
    expected: Option<String>,
    content: String,
}

#[derive(Serialize, Debug)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum NoteResult {
    Saved { revision: String },
    Conflict { current: Option<String> },
    Uncertain,
}

fn save(local: &Path, vault: &str, args: NoteWrite) -> Result<NoteResult, String> {
    save_with_replace(local, vault, args, Staged::replace)
}

pub(super) fn save_with_replace(
    local: &Path,
    vault: &str,
    args: NoteWrite,
    replace: impl FnOnce(Staged, &Path) -> io::Result<()>,
) -> Result<NoteResult, String> {
    if !valid_id(&args.operation_id)
        || args.expected.is_none() != (args.mode == WriteMode::Recreate)
    {
        return Err(ui_msg!("badFilePath"));
    }
    let root = root_path(vault)?;
    if scope(&root)? != args.root_id {
        return Err(ui_msg!("pathOutsideVault"));
    }
    let target = checked_target(&root, &args.path, false)?;
    // 按绝对路径分桶，避免一篇文稿永久留下一个锁。相同文件以不同库层级打开也共用锁。
    let _lock = lock_target(local, &target)?;
    // 若同一目录也用于今日速记，则与速记写入者协作。
    let daily = target.with_file_name(".notelume-daily.lock");
    let _daily_lock = if daily.try_exists().map_err(|e| e.to_string())? {
        Some(lock_file(&daily)?)
    } else {
        None
    };
    let rel = &args.path;
    let err = |e: io::Error| ui_msg!("saveFailed", "path" => rel, "err" => e);
    let check = |allow_create| {
        if root_path(vault)? != root || checked_target(&root, rel, allow_create)? != target {
            return Err(ui_msg!("pathOutsideVault"));
        }
        load_file(&target)
    };
    let before = check(false)?;
    let revision = digest(args.content.as_bytes());
    if args.expected.is_some() && before.as_deref() == Some(&args.content) {
        return Ok(NoteResult::Saved { revision });
    }
    let current = before.as_ref().map(|s| digest(s.as_bytes()));
    if current != args.expected {
        return Ok(NoteResult::Conflict { current });
    }
    if let Some(before) = before {
        let staged =
            Staged::named(&target, args.content.as_bytes(), &args.operation_id).map_err(err)?;
        staged.inherit_permissions(&target).map_err(err)?;
        // 主动覆盖和历史回滚前，留下不会被下一次自动保存挤掉的磁盘原文。
        if args.mode == WriteMode::Replace {
            note_history::save_snapshot(&root, rel, &before)?;
        }
        note_history::save_previous(&root, rel, &before)?;
        // 外部编辑器不一定持锁。暂存和备份期间发生的变更也必须拦截。
        let latest = check(false)?;
        if latest.as_deref() != Some(&before) {
            return Ok(NoteResult::Conflict {
                current: latest.map(|s| digest(s.as_bytes())),
            });
        }
        replace(staged, &target).map_err(err)?;
    } else {
        // Ctrl+S 恢复本窗口已删除的笔记。最后一步仍是 create_new，不能替换同名新文件。
        if let Some(text) = check(true)? {
            return Ok(NoteResult::Conflict {
                current: Some(digest(text.as_bytes())),
            });
        }
        match write_new(&target, args.content.as_bytes()) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                return Ok(NoteResult::Conflict {
                    current: check(false)?.map(|v| digest(v.as_bytes())),
                });
            }
            Err(e) => return Err(err(e)),
        }
    }
    match check(false) {
        Ok(Some(content)) if content == args.content => Ok(NoteResult::Saved { revision }),
        _ => Ok(NoteResult::Uncertain),
    }
}

#[tauri::command(async)]
pub(crate) fn save_note_if_current(
    app: tauri::AppHandle,
    vault_root: String,
    args: NoteWrite,
) -> Result<NoteResult, String> {
    save(&local_dir(&app)?, &vault_root, args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(snapshot: &NoteRead, filename: &str, content: &str) -> NoteWrite {
        NoteWrite {
            path: filename.into(),
            root_id: snapshot.root_id.clone(),
            operation_id: unique_id()[..32].to_owned(),
            mode: WriteMode::Update,
            expected: Some(snapshot.revision.clone()),
            content: content.into(),
        }
    }

    #[test]
    fn same_length_edits_conflict_and_deletion_requires_exclusive_manual_recreation() {
        let dir = crate::tests::temp_case("m01-save");
        let root = dir.display().to_string();
        let rel = "目录/笔记 100% e\u{301}.MARKDOWN";
        fs::create_dir(dir.join("目录")).unwrap();
        let target = dir.join(rel);
        let original = "\u{feff}原文\r\n";
        fs::write(&target, original).unwrap();
        let before = read_note_with_version(root.clone(), rel.into()).unwrap();
        assert_eq!(before.content, original);
        let first = "\u{feff}甲文\r\n";
        let second = "\u{feff}乙文\r\n";
        let write = |s| save(&dir, &root, edit(&before, rel, s)).unwrap();
        assert!(matches!(write(first), NoteResult::Saved { .. }));
        assert!(matches!(
            write(second),
            NoteResult::Conflict { current: Some(_) }
        ));
        assert_eq!(fs::read_to_string(&target).unwrap(), first);
        let previous = dir
            .join(".notelume-backup/previous")
            .join(format!("{}.md", digest(rel.as_bytes())));
        assert_eq!(fs::read_to_string(&previous).unwrap(), original);
        // 应答丢失后重试同一份内容，不产生又一份写前快照。
        assert!(matches!(write(first), NoteResult::Saved { .. }));
        assert_eq!(fs::read_to_string(&previous).unwrap(), original);
        let latest = read_note_with_version(root.clone(), rel.into()).unwrap();
        fs::write(&target, original).unwrap();
        assert!(matches!(
            save(&dir, &root, edit(&latest, rel, second)).unwrap(),
            NoteResult::Conflict { .. }
        ));
        fs::rename(dir.join("目录"), dir.join("移走")).unwrap();
        assert!(matches!(
            write(second),
            NoteResult::Conflict { current: None }
        ));
        assert!(!dir.join("目录").exists());
        let mut missing_revision = edit(&before, rel, second);
        missing_revision.expected = None;
        assert!(save(&dir, &root, missing_revision).is_err());
        assert!(!dir.join("目录").exists());
        let recreate = || {
            let mut args = edit(&before, rel, second);
            args.expected = None;
            args.mode = WriteMode::Recreate;
            save(&dir, &root, args).unwrap()
        };
        assert!(matches!(recreate(), NoteResult::Saved { .. }));
        fs::write(&target, "new occupant").unwrap();
        assert!(matches!(
            recreate(),
            NoteResult::Conflict { current: Some(_) }
        ));
        assert_eq!(fs::read_to_string(&target).unwrap(), "new occupant");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn replace_keeps_disk_history_after_later_saves_and_checks_the_final_bytes() {
        let dir = crate::tests::temp_case("m01-replace");
        let root = dir.display().to_string();
        let target = dir.join("a.md");
        fs::write(&target, "reviewed").unwrap();
        let read = || read_note_with_version(root.clone(), "a.md".into()).unwrap();
        let mut overwrite = edit(&read(), "a.md", "user");
        overwrite.mode = WriteMode::Replace;
        assert!(matches!(
            save(&dir, &root, overwrite).unwrap(),
            NoteResult::Saved { .. }
        ));
        let result = save_with_replace(
            &dir,
            &root,
            edit(&read(), "a.md", "second"),
            |staged, path| {
                staged.replace(path)?;
                fs::write(path, "third party")
            },
        )
        .unwrap();
        assert!(matches!(result, NoteResult::Uncertain));
        assert_eq!(read().content, "third party");
        let entries = note_history::list_backups(root.clone(), Some("a.md".into())).unwrap();
        let items = serde_json::to_value(entries).unwrap();
        assert_eq!(items.as_array().unwrap().len(), 2);
        for (entry, want) in items.as_array().unwrap().iter().zip(["user", "reviewed"]) {
            let content =
                note_history::read_backup(root.clone(), entry["path"].as_str().unwrap().into())
                    .unwrap();
            assert_eq!(content, want);
        }
        let mut invalid = edit(&read(), "a.md", "bad");
        invalid.operation_id = "../bad".to_string();
        assert!(save(&dir, &root, invalid).is_err());
        assert!(crate::write_md_file(root.clone(), "a.md".into(), "bypass".into()).is_err());
        assert_eq!(read().content, "third party");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn readonly_note_and_preexisting_stage_are_preserved() {
        let dir = crate::tests::temp_case("m01-readonly");
        let root = dir.display().to_string();
        let target = dir.join("a.md");
        fs::write(&target, "stable").unwrap();
        let read = read_note_with_version(root.clone(), "a.md".into()).unwrap();
        let permissions = fs::metadata(&target).unwrap().permissions();
        let mut readonly = permissions.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&target, readonly).unwrap();
        assert!(save(&dir, &root, edit(&read, "a.md", "bad")).is_err());
        fs::set_permissions(&target, permissions).unwrap();
        let args = edit(&read, "a.md", "bad");
        let other = dir.join(format!(".nl-{}.tmp", args.operation_id));
        fs::write(&other, "unrelated").unwrap();
        assert!(save(&dir, &root, args).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "stable");
        assert_eq!(fs::read_to_string(&other).unwrap(), "unrelated");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_paths_invalid_data_and_backup_failure_leave_original_untouched() {
        let dir = crate::tests::temp_case("m01-bad-save");
        let root = dir.display().to_string();
        let target = dir.join("a.md");
        fs::write(&target, "stable").unwrap();
        let before = read_note_with_version(root.clone(), "a.md".into()).unwrap();
        for rel in [
            "",
            "../a.md",
            "new/../a.md",
            "/a.md",
            "dir//a.md",
            "C:/a.md",
            "a.txt",
            "a.md:bad.md",
            r"dir\a.md",
            "./a.md",
        ] {
            assert!(
                save(&dir, &root, edit(&before, rel, "bad")).is_err(),
                "{rel}"
            );
        }
        #[cfg(windows)]
        for rel in ["aux.md", "COM1.md", "x./a.md", "x /a.md"] {
            assert!(validate_rel(rel).is_err());
        }
        assert!(!dir.join("new").exists());
        let mut bad_root = edit(&before, "a.md", "bad");
        bad_root.root_id = "other".into();
        assert!(save(&dir, &root, bad_root).is_err());
        fs::write(dir.join(".notelume-backup"), "blocked").unwrap();
        assert!(save(&dir, &root, edit(&before, "a.md", "bad")).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "stable");
        assert!(!fs::read_dir(&dir).unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")));
        fs::write(&target, [0xff, 0xfe]).unwrap();
        assert!(read_note_with_version(root.clone(), "a.md".into()).is_err());
        assert!(save(&dir, &root, edit(&before, "a.md", "bad")).is_err());
        assert_eq!(fs::read(&target).unwrap(), [0xff, 0xfe]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn outside_links_cannot_redirect_notes_or_history() {
        let dir = crate::tests::temp_case("m01-links");
        let root = dir.display().to_string();
        let other = crate::tests::temp_case("m01-other");
        fs::write(dir.join("a.md"), "stable").unwrap();
        let before = read_note_with_version(root.clone(), "a.md".into()).unwrap();
        std::os::unix::fs::symlink(&other, dir.join("folder")).unwrap();
        std::os::unix::fs::symlink(&other, dir.join(".notelume-backup")).unwrap();
        assert!(save(&dir, &root, edit(&before, "a.md", "bad")).is_err());
        assert!(read_note_with_version(root, "folder/a.md".into()).is_err());
        assert!(fs::read_dir(&other).unwrap().next().is_none());
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(other).unwrap();
    }

    #[test]
    fn two_processes_writing_one_revision_have_one_winner() {
        const PARENT: &str = "NL_M01_WRITER_PARENT";
        const WRITER: &str = "NL_M01_WRITER_NAME";
        let parent = std::env::var(PARENT)
            .ok()
            .map(|s| s.parse::<u32>().unwrap());
        let dir = std::env::temp_dir().join(format!(
            "notelume-m01-race-{}",
            parent.unwrap_or_else(std::process::id)
        ));
        let vault = dir.join("vault");
        let root = vault.display().to_string();
        let rel = "test.md";
        if parent.is_some() {
            let name = std::env::var(WRITER).unwrap();
            assert!(matches!(name.as_str(), "one" | "two"));
            let read = read_note_with_version(root.clone(), rel.into()).unwrap();
            fs::write(dir.join(format!("{name}.ready")), []).unwrap();
            let peer = if name == "one" { "two" } else { "one" };
            let start = std::time::Instant::now();
            while !dir.join(format!("{peer}.ready")).exists() {
                assert!(start.elapsed().as_secs() < 20);
                std::thread::sleep(std::time::Duration::from_millis(4));
            }
            let won = match save(&dir, &root, edit(&read, rel, &name)).unwrap() {
                NoteResult::Saved { .. } => true,
                NoteResult::Conflict { current: Some(_) } => false,
                other => panic!("{other:?}"),
            };
            fs::write(dir.join(format!("{name}.result")), won.to_string()).unwrap();
            return;
        }
        fs::create_dir(&dir).unwrap();
        fs::create_dir(&vault).unwrap();
        fs::write(vault.join(rel), "old").unwrap();
        let mut children = ["one", "two"].map(|name| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "note_storage::tests::two_processes_writing_one_revision_have_one_winner",
                ])
                .env(PARENT, std::process::id().to_string())
                .env(WRITER, name)
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap()
        });
        let statuses = children.each_mut().map(|child| child.wait().unwrap());
        assert!(statuses.iter().all(|s| s.success()));
        let winner = fs::read_to_string(vault.join(rel)).unwrap();
        assert!(matches!(winner.as_str(), "one" | "two"));
        for name in ["one", "two"] {
            let won = fs::read_to_string(dir.join(format!("{name}.result"))).unwrap();
            assert_eq!(won, (winner == name).to_string());
        }
        assert_eq!(
            fs::read_to_string(
                vault
                    .join(".notelume-backup/previous")
                    .join(format!("{}.md", digest(rel.as_bytes())))
            )
            .unwrap(),
            "old"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
