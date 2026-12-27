use super::*;
use std::fs;
use std::path::PathBuf;

struct Fixture {
    path: PathBuf,
    vault: Vault,
    private: Dir,
}

impl Fixture {
    fn new() -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "notelume-ohos-{}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("private")).unwrap();
        fs::create_dir(path.join("notes")).unwrap();
        let private =
            Dir::open_ambient_dir(path.join("private"), cap_std::ambient_authority()).unwrap();
        let vault = Vault::open(
            "file://docs/NoteLume".into(),
            "NoteLume".into(),
            &path.join("notes"),
            42,
        )
        .unwrap();
        Self {
            path,
            private,
            vault,
        }
    }

    fn save(&self, rel: &str, text: &str, version: Option<&str>) -> Result<Saved> {
        self.vault.save(
            &self.private,
            &Save {
                rel: rel.into(),
                text: text.into(),
                expected_disk_version: version.map(String::from),
                edit_version: 12,
            },
        )
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // The fixture creates this unique directory exclusively, never a user's vault.
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn only_relative_markdown_paths() {
    for path in [
        "",
        "C:/x.md",
        "file://docs/foo.md",
        "file:/foo.md",
        "/x.md",
        "a//b.md",
        "..",
        "../outside.md",
        "foo/../x.md",
        ".hidden/x.md",
        "a\\b.md",
        "a\0b.md",
        "x.png",
        ".md",
    ] {
        assert_eq!(validate(path), Err("escape"), "{path:?}");
    }
    for path in [
        "中文 笔记 100%.md",
        "A/三/Child.MD",
        "a/%2e%2e/100%25.markdown",
    ] {
        validate(path).unwrap();
    }
}

#[test]
fn exact_uri_and_generation_bind_the_session() {
    let f = Fixture::new();
    assert_eq!(f.vault.name, "NoteLume");
    assert_eq!(f.vault.uri, "file://docs/NoteLume");
    f.vault.authorize(&f.vault.session).unwrap();
    let mut stale = f.vault.session.clone();
    stale.generation += 1;
    assert_eq!(f.vault.authorize(&stale), Err("stale"));
    for uri in [
        "file://docs/notelume",
        "file://docs/NoteLume/",
        "file://docs/Note%4Cume",
    ] {
        let wrong = Session {
            vault_id: digest(uri.as_bytes()),
            generation: 42,
        };
        assert_eq!(f.vault.authorize(&wrong), Err("stale"));
    }
}

#[test]
fn nested_files_backup_exclusive_create_and_duplicate_detection() {
    let f = Fixture::new();
    let dir = f.path.join("notes/A/二");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("ignore.txt"), "ignored").unwrap();
    fs::write(dir.join(".hidden.md"), "ignored").unwrap();
    let rel = "A/二/中文 笔记 100%.md";
    let old = f.save(rel, "# 示例\r\n", None).unwrap();
    assert_eq!(f.vault.scan().unwrap(), vec![rel]);
    assert_eq!(f.save(rel, "duplicate", None).err(), Some("exists"));
    let content = "正文\n".repeat(150_000);
    let new = f.save(rel, &content, Some(&old.disk_version)).unwrap();
    assert_eq!(new.edit_version, 12);
    assert_eq!(f.vault.read(rel).unwrap().text, content);
    assert_eq!(new.disk_version, digest(content.as_bytes()));
    let key = f.vault.key(rel).unwrap();
    assert_eq!(
        f.private.read(format!("{key}.bak")).unwrap(),
        "# 示例\r\n".as_bytes()
    );
    assert_eq!(fs::read_dir(dir).unwrap().count(), 3);
}

#[test]
fn interruption_external_edit_and_delete_keep_external_state() {
    let f = Fixture::new();
    let file = f.path.join("notes/note.md");
    let first = f.save("note.md", "aaaa", None).unwrap();
    let input = Save {
        rel: "note.md".into(),
        text: "new version".into(),
        expected_disk_version: Some(first.disk_version),
        edit_version: 5,
    };
    let attempt = |hook| f.vault.save_checked(&f.private, &input, hook).err();
    assert_eq!(attempt(|| Err("io")), Some("io"));
    assert_eq!(fs::read_to_string(&file).unwrap(), "aaaa");
    let result = f.vault.save_checked(&f.private, &input, || {
        fs::write(&file, "bbbb").unwrap();
        Ok(())
    });
    assert_eq!(result.err(), Some("conflict"));
    assert_eq!(fs::read_to_string(&file).unwrap(), "bbbb");
    assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
    fs::remove_file(&file).unwrap();
    assert_eq!(f.vault.save(&f.private, &input).err(), Some("conflict"));
    assert!(!file.exists());
}

#[test]
fn exclusive_provider_fallback_handles_existing_targets_without_truncation() {
    let f = Fixture::new();
    let stage = Stage::prepare(&f.vault.root, b"original").unwrap();
    stage.copy_exclusive("copy.md").unwrap();
    assert_eq!(f.vault.read("copy.md").unwrap().text, "original");
    f.vault.root.write("copy.md", "updated").unwrap();
    assert_eq!(stage.copy_exclusive("copy.md"), Err("exists"));
    assert_eq!(f.vault.read("copy.md").unwrap().text, "updated");
}

#[test]
fn new_file_race_never_replaces_a_competitor() {
    let f = Fixture::new();
    let stage = Stage::prepare(&f.vault.root, b"mine").unwrap();
    f.vault.root.write("race.md", "theirs").unwrap();
    assert_eq!(stage.commit("race.md", true), Err("exists"));
    assert_eq!(f.vault.read("race.md").unwrap().text, "theirs");
}

#[test]
fn skip_non_utf8_and_reject_large_writes() {
    let f = Fixture::new();
    f.vault.root.write("binary.md", [0xff, 0xfe]).unwrap();
    assert_eq!(f.vault.read("binary.md").err(), Some("encoding"));
    assert_eq!(
        f.save("huge.md", &"a".repeat(MAX_NOTE + 1), None).err(),
        Some("too_large")
    );
    assert!(!f.vault.root.exists("huge.md"));
}

#[test]
fn scan_500_notes_without_walking_hidden_directories() {
    let f = Fixture::new();
    f.vault.root.create_dir(".app").unwrap();
    f.vault.root.write(".app/config.md", "private").unwrap();
    for n in 0..500 {
        f.vault
            .root
            .write(format!("笔记 {n}.md"), "# 标题")
            .unwrap();
    }
    assert_eq!(f.vault.scan().unwrap().len(), 500);
    assert_eq!(f.vault.read(".app/config.md").err(), Some("escape"));
}

#[test]
fn private_drafts_survive_reopen_and_are_bound_to_one_vault() {
    let f = Fixture::new();
    let rel = "一级/二级/草稿 100%.md";
    let data = Draft {
        base: digest(b"original"),
        text: "你好\r\n\n第三行🙂\0".into(),
    };
    let revision = f
        .vault
        .update_draft(&f.private, rel, None, Some(data.clone()))
        .unwrap()
        .unwrap();
    let reopened = Vault::open(
        f.vault.uri.clone(),
        "Reopened".into(),
        &f.path.join("notes"),
        43,
    )
    .unwrap();
    assert_eq!(reopened.list_drafts(&f.private).unwrap(), vec![rel]);
    let recovered = reopened.read_draft(&f.private, rel).unwrap().unwrap();
    assert_eq!(recovered.data.text, data.text);
    assert_eq!(recovered.revision, revision);
    assert_eq!(
        reopened.update_draft(&f.private, rel, None, None),
        Err("draft_conflict")
    );
    let changed = Draft {
        text: "second edit".into(),
        ..data
    };
    let new_rev = reopened
        .update_draft(&f.private, rel, Some(&revision), Some(changed))
        .unwrap();
    assert_eq!(
        reopened.update_draft(&f.private, rel, Some(&revision), None),
        Err("draft_conflict")
    );
    assert_eq!(
        reopened
            .read_draft(&f.private, rel)
            .unwrap()
            .unwrap()
            .data
            .text,
        "second edit"
    );
    let scratch = Vault::scratch(&f.private, 44).unwrap();
    assert!(scratch.is_scratch());
    assert!(scratch.list_drafts(&f.private).unwrap().is_empty());
    assert!(scratch.read_draft(&f.private, rel).unwrap().is_none());
    assert_eq!(
        reopened.update_draft(&f.private, rel, new_rev.as_deref(), None),
        Ok(None)
    );
    assert!(reopened.list_drafts(&f.private).unwrap().is_empty());
}

#[test]
fn scratch_notes_are_private_and_malformed_drafts_are_never_overwritten() {
    let f = Fixture::new();
    let scratch = Vault::scratch(&f.private, 2).unwrap();
    let rel = "草稿.md";
    let input = Save {
        rel: rel.into(),
        text: "原稿".into(),
        expected_disk_version: None,
        edit_version: 1,
    };
    let saved = scratch.save(&f.private, &input).unwrap();
    assert_eq!(
        Vault::scratch(&f.private, 3)
            .unwrap()
            .read(rel)
            .unwrap()
            .text,
        "原稿"
    );
    assert!(f.vault.scan().unwrap().is_empty());
    let draft = Draft {
        base: saved.disk_version,
        text: "待保存".into(),
    };
    assert_eq!(
        scratch.update_draft(&f.private, "../bad.md", None, Some(draft.clone())),
        Err("escape")
    );
    let name = format!("drafts-scratch/{}.draft", scratch.key(rel).unwrap());
    scratch.list_drafts(&f.private).unwrap();
    f.private.write(&name, b"corrupt").unwrap();
    assert_eq!(
        scratch.update_draft(&f.private, rel, None, Some(draft)),
        Err("storage")
    );
    assert_eq!(f.private.read(&name).unwrap(), b"corrupt");
}

use serde_json::{json, Value};

impl Fixture {
    fn write_request(
        &self,
        path: &str,
        mode: &str,
        expected: Option<&str>,
        content: &str,
    ) -> NoteWrite {
        serde_json::from_value(json!({
            "rootId":self.vault.session.vault_id, "path":path, "mode":mode, "expected":expected,
            "content":content, "operationId":"0123456789abcdef0123456789abcdef"
        }))
        .unwrap()
    }

    fn request(&self, value: Value) -> Result<Value> {
        self.vault
            .files(&self.private, serde_json::from_value(value).unwrap())
    }
}

#[test]
fn conditional_save_conflict_recreate_and_retry_do_not_replace_external_work() {
    let f = Fixture::new();
    let path = "课题/一/原稿.md";
    let create = f.write_request(path, "recreate", None, "第一次");
    let save = |args: &NoteWrite| f.vault.conditional_save(&f.private, args, |_| Ok(()));
    let rev = digest("第一次".as_bytes());
    assert_eq!(
        save(&create),
        Ok(NoteResult::Saved {
            revision: rev.clone()
        })
    );
    assert_eq!(
        save(&create),
        Ok(NoteResult::Conflict {
            current: Some(rev.clone())
        })
    );
    let update = f.write_request(path, "update", Some(&rev), "第二次");
    assert_eq!(
        f.vault.conditional_save(&f.private, &update, |old| {
            assert_eq!(old, "第一次");
            Err("backup")
        }),
        Err("backup")
    );
    assert_eq!(f.vault.read(path).unwrap().text, "第一次");
    let new = digest("第二次".as_bytes());
    for _ in 0..2 {
        assert_eq!(
            save(&update),
            Ok(NoteResult::Saved {
                revision: new.clone()
            })
        );
    }
    let replace = f.write_request(path, "replace", Some(&new), "合并");
    assert_eq!(
        f.vault.conditional_save(&f.private, &replace, |old| {
            assert_eq!(old, "第二次");
            f.vault.root.write(path, "外部改动").unwrap();
            Ok(())
        }),
        Ok(NoteResult::Conflict {
            current: Some(digest("外部改动".as_bytes()))
        })
    );
    assert_eq!(f.vault.read(path).unwrap().text, "外部改动");
    f.vault.root.remove_file(path).unwrap();
    assert_eq!(save(&update), Ok(NoteResult::Conflict { current: None }));
    assert!(!f.vault.root.exists(path));
}

#[test]
fn conditional_save_requires_matching_vault_mode_and_exclusive_lock() {
    let f = Fixture::new();
    let path = "name.md";
    let save = |args: &NoteWrite| {
        f.vault
            .conditional_save(&f.private, args, |_| panic!("unexpected backup"))
    };
    for (mode, expected) in [
        ("update", None),
        ("replace", None),
        ("recreate", Some("rev")),
    ] {
        assert_eq!(
            save(&f.write_request(path, mode, expected, "")),
            Err("operation")
        );
    }
    let other = Fixture::new();
    let args = f.write_request(path, "recreate", None, "");
    let scratch = Vault::scratch(&other.private, 1).unwrap();
    assert_eq!(
        scratch.conditional_save(&other.private, &args, |_| Ok(())),
        Err("stale")
    );
    let _lock = f.vault.lock(&f.private, path).unwrap();
    assert_eq!(save(&args), Err("busy"));
    assert!(!f.vault.root.exists(path));
}

#[test]
fn daily_note_and_batch_reads_are_version_aware() {
    let f = Fixture::new();
    let path = "日记/2026/12.md";
    let open = || f.request(json!({"action":"openDaily","path":path,"seed":"初稿"}));
    assert_eq!(open(), Ok(json!("初稿")));
    let edit = |old: &str, content: &str| {
        f.request(json!({"action":"saveDaily","path":path,"expected":old,"content":content}))
    };
    assert_eq!(edit("初稿", "新稿"), Ok(json!(true)));
    assert_eq!(edit("初稿", "旧窗口编辑"), Ok(json!(false)));
    assert_eq!(open(), Ok(json!("新稿")));
    f.vault.root.write("binary.md", [255]).unwrap();
    assert_eq!(
        f.request(json!({"action":"batch","paths":[path,"binary.md","missing.md"]})),
        Ok(json!([
            {"path":path,"content":"新稿"},{"path":"binary.md","content":null},{"path":"missing.md","content":null}
        ]))
    );
    assert_eq!(
        f.request(json!({"action":"batch","paths":vec![path;65]})),
        Err("too_large")
    );
    assert_eq!(
        f.request(json!({"action":"batch","paths":["../outside.md"]})),
        Err("escape")
    );
}

#[test]
fn canvas_versions_and_safe_moves() {
    let f = Fixture::new();
    let path = "例子/一.canvas";
    let save = |expected: Value, content: &str| {
        f.request(json!({"action":"writeCanvas","path":path,"expected":expected,"content":content}))
    };
    let version = save(Value::Null, "{}").unwrap();
    assert_eq!(save(Value::Null, "overwrite"), Err("exists"));
    assert_eq!(save(json!("wrong"), "overwrite"), Err("conflict"));
    let next = save(version, "{\"nodes\":[]}").unwrap();
    assert_eq!(
        f.request(json!({"action":"readCanvas","path":path})),
        Ok(json!({"revision":next,"content":"{\"nodes\":[]}"}))
    );
    f.save("keep.md", "safe", None).unwrap();
    assert_eq!(
        f.request(json!({"action":"rename","from":path,"to":"keep.md"})),
        Err("unsupported")
    );
    for dest in ["../a.canvas", ".git/a.canvas", "/a.canvas"] {
        assert_eq!(
            f.request(json!({"action":"rename","from":path,"to":dest})),
            Err("escape")
        );
    }
    f.request(json!({"action":"rename","from":"例子","to":"笔记"}))
        .unwrap();
    assert!(f.vault.root.exists("笔记/一.canvas"));
    assert_eq!(f.vault.read("keep.md").unwrap().text, "safe");
}

#[test]
fn attachments_deduplicate_and_stale_trash_does_not_delete_new_bytes() {
    let f = Fixture::new();
    let path = "assets/test.png";
    let first = f.vault.import(path, "AQID").unwrap();
    assert_eq!(first, path);
    let other = f.vault.import(path, "BAUG").unwrap();
    assert_ne!(first, other);
    assert_eq!(f.vault.import(path, "BAUG").unwrap(), other);
    assert_eq!(
        f.request(json!({"action":"readImage","path":path})),
        Ok(json!("data:image/png;base64,AQID"))
    );
    let list = f.request(json!({"action":"entries"})).unwrap();
    let stamp = list
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["path"] == path)
        .unwrap()["stamp"]
        .clone();
    let trash = || f.request(json!({"action":"trash","path":path,"stamp":stamp}));
    f.vault.root.write(path, b"changed").unwrap();
    assert_eq!(trash(), Err("conflict"));
    assert_eq!(f.vault.root.read(path).unwrap(), b"changed");
    assert_eq!(f.vault.import("bad.exe", "AQID"), Err("unsupported"));
    assert_eq!(f.vault.import(".git/config", "AQID"), Err("escape"));
    assert_eq!(f.vault.import("bad.md", "/w=="), Err("encoding"));
    f.save("trash.md", "recoverable", None).unwrap();
    f.request(json!({"action":"trash","path":"trash.md"}))
        .unwrap();
    assert!(!f.vault.root.exists("trash.md"));
    let folder = f
        .vault
        .root
        .read_dir(".trash")
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    assert_eq!(
        folder.open_dir().unwrap().read("trash.md").unwrap(),
        b"recoverable"
    );
}

#[test]
fn git_is_scoped_to_the_selected_root_and_refuses_external_metadata() {
    let f = Fixture::new();
    let _parent = git2::Repository::init(&f.path).unwrap();
    let open = || f.vault.git(&f.path, "git_open", Value::Null);
    assert_eq!(open().unwrap()["isRepo"], false);
    f.vault.root.write(".git", "gitdir: ../.git").unwrap();
    assert_eq!(open(), Err("git_layout"));
    f.vault.root.remove_file(".git").unwrap();
    f.vault.git(&f.path, "git_init", Value::Null).unwrap();
    f.vault
        .root
        .write(".git/objects/info/alternates", "../objects")
        .unwrap();
    assert_eq!(open(), Err("git_layout"));
    f.vault
        .root
        .remove_file(".git/objects/info/alternates")
        .unwrap();
    f.vault
        .root
        .write(".git/config", "[include]\n path=../other.config\n")
        .unwrap();
    assert_eq!(open(), Err("git_layout"));
    f.vault
        .root
        .write(".git/config", "[core]\n worktree=..\n")
        .unwrap();
    assert_eq!(open(), Err("git_layout"));
}

#[test]
fn git_commit_log_diff_branch_checkout_and_revert_roundtrip() {
    let f = Fixture::new();
    let git = |action: &str, args: Value| f.vault.git(&f.path, action, args);
    let noargs = |action: &str| git(action, json!({}));
    let name = "项目.md";
    f.save(name, "初稿\n", None).unwrap();
    f.vault.root.write("unrelated.txt", "ignored").unwrap();
    assert_eq!(noargs("git_init").unwrap()["hasHead"], false);
    assert_eq!(noargs("git_status").unwrap().as_array().unwrap().len(), 2);
    assert_eq!(
        git(
            "git_diff_file",
            json!({"path":"../outside.md","against":"HEAD"})
        ),
        Err("escape")
    );
    let diff =
        |against: &str| git("git_diff_file", json!({"path":name,"against":against})).unwrap();
    assert!(diff("HEAD").as_str().unwrap().contains("+初稿"));
    let id = git(
        "git_commit_all",
        json!({"message":"第一版","name":"测试","email":"test@example.invalid"}),
    )
    .unwrap();
    assert_eq!(noargs("git_status").unwrap(), json!([]));
    assert_eq!(noargs("git_config_identity").unwrap()["name"], "测试");
    assert_eq!(
        git("git_commit_all", json!({"message":"no changes"})),
        Err("git_empty")
    );
    assert_eq!(
        git("git_r_commit_files", json!({"hash":id["id"]}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(noargs("git_log").unwrap()[0]["summary"], "第一版");
    assert_eq!(
        git("git_r_branch_create", json!({"name":"../outside"})),
        Err("git_branch")
    );
    git("git_r_branch_create", json!({"name":"notes"})).unwrap();
    assert_eq!(
        noargs("git_r_branch_list")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    f.vault.root.write(name, "修改\n").unwrap();
    assert_eq!(
        git("git_r_checkout", json!({"refName":"main"})),
        Err("git_dirty")
    );
    assert!(diff("HEAD").as_str().unwrap().contains("-初稿"));
    let second = git("git_commit_all", json!({"message":"第二版"})).unwrap();
    assert!(diff(second["id"].as_str().unwrap())
        .as_str()
        .unwrap()
        .contains("+修改"));
    git("git_r_checkout", json!({"refName":"main"})).unwrap();
    assert_eq!(f.vault.read(name).unwrap().text, "初稿\n");
    git("git_r_checkout", json!({"refName":"notes"})).unwrap();
    assert_eq!(f.vault.read(name).unwrap().text, "修改\n");
    git("git_r_revert", json!({"hash":second["id"]})).unwrap();
    assert_eq!(f.vault.read(name).unwrap().text, "初稿\n");
    assert_eq!(noargs("git_log").unwrap().as_array().unwrap().len(), 3);
    f.vault.root.write(name, "未保存").unwrap();
    git("git_discard", json!({"path":name})).unwrap();
    assert_eq!(f.vault.read(name).unwrap().text, "初稿\n");
    assert_eq!(f.vault.root.read("unrelated.txt").unwrap(), b"ignored");
}
