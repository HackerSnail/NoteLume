//! Real Git stateless RPC over pipes to per-test bare repositories. No socket,
//! Git credentials, user configuration or checkout of the source tree.
use super::*;
use serde_json::{json, Value};
use std::process::{Command, Stdio};
use std::sync::Arc;

const ORIGIN: &str = "https://git.example.invalid/test/notes.git";

fn server(root: &Path) -> Rpc {
    let path = root.join("server.git");
    git2::Repository::init_bare(&path).unwrap();
    Arc::new(move |exchange: Exchange| {
        let op = match exchange.service {
            "git-upload-pack" => "upload-pack",
            "git-receive-pack" => "receive-pack",
            _ => panic!("unexpected request"),
        };
        let mut command = Command::new("git");
        command
            .current_dir(&path)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_OBJECT_DIRECTORY")
            .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
            .env_remove("GIT_CONFIG_COUNT")
            .env_remove("GIT_PROTOCOL")
            .arg(op)
            .arg("--stateless-rpc");
        let listing = exchange.body.is_none();
        if listing {
            command.arg("--advertise-refs");
        }
        let mut child = command
            .arg(".")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("git is required for the offline RPC tests");
        if let Some(body) = exchange.body {
            child.stdin.take().unwrap().write_all(&body).unwrap();
        }
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let mut bytes = Vec::new();
        if listing {
            let banner = format!("# service={}\n", exchange.service);
            bytes.extend_from_slice(format!("{:04x}{banner}0000", banner.len() + 4).as_bytes());
        }
        bytes.extend(out.stdout);
        Ok(bytes)
    })
}

impl Fixture {
    fn git(&self, cmd: &str, args: Value) -> Result<Value> {
        self.vault.git(&self.path, cmd, args)
    }
    fn init_remote(&self) {
        self.git("git_init", Value::Null).unwrap();
        self.git("git_r_remote_add", json!({"name":"origin","url":ORIGIN}))
            .unwrap();
    }
    fn edit_commit(&self, path: &str, text: &str) -> String {
        self.vault.root.write(path, text).unwrap();
        self.git(
            "git_commit_all",
            json!({"message":text, "name":"QA","email":"qa@example.invalid"}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn plan(&self, action: &str) -> Plan {
        serde_json::from_value(self.git("git_r_plan", json!({"operation":action})).unwrap())
            .unwrap()
    }
    fn sync_git(&self, plan: &Plan, rpc: &Rpc) -> Result<Value> {
        let transfer = self
            .vault
            .git_transfer(&self.path, plan.clone(), rpc.clone())?;
        self.vault.git_apply(&self.path, transfer)
    }
    fn op(&self, action: &str, rpc: &Rpc) -> Result<Value> {
        self.sync_git(&self.plan(action), rpc)
    }
}

#[test]
fn git_remote_profiles_reject_unsafe_endpoints_and_hide_inherited_secrets() {
    let f = Fixture::new();
    f.init_remote();
    for url in [
        "file:///etc/passwd",
        "https://token@git.example.invalid/user/n.git",
        "https://git.example.invalid/a?token=one",
        "https://git.example.invalid/a#secret",
        "http://git.example.invalid/notes",
        "http://127.0.0.1:80/test",
        "ssh://host/notes",
        "https://git.example.invalid/a/../notes",
        "https://git.example.invalid/a%2fb",
        "https://git.example.invalid/a\nheader",
    ] {
        assert_eq!(
            f.git("git_r_remote_set_url", json!({"name":"origin","url":url})),
            Err("git_url"),
            "{url}"
        );
    }
    assert_eq!(
        f.git("git_r_remote_list", Value::Null).unwrap()[0]["url"],
        ORIGIN
    );
    let auth = Credentials {
        username: "qa".into(),
        token: "one-time-test".into(),
    };
    assert!(auth.check(&f.plan("fetch")).is_ok());
    f.git(
        "git_r_remote_set_url",
        json!({"name":"origin","url":"http://127.0.0.1:18555/notes.git/"}),
    )
    .unwrap();
    assert_eq!(auth.check(&f.plan("fetch")), Err("git_auth"));
    let repo = git2::Repository::open(f.path.join("notes")).unwrap();
    repo.remote_set_url("origin", "https://hidden@git.example.invalid/a.git")
        .unwrap();
    let list = f.git("git_r_remote_list", Value::Null).unwrap();
    assert_eq!(list[0]["unsupported"], true);
    assert!(!list.to_string().contains("hidden"));
    assert_eq!(
        f.git("git_r_plan", json!({"operation":"fetch"})),
        Err("git_url")
    );
}

#[test]
fn first_pull_into_empty_vault_accepts_remote_ignore_and_preserves_custom_local_rules() {
    let host = Fixture::new();
    let receiver = Fixture::new();
    let custom = Fixture::new();
    let rpc = server(&host.path);
    let rules = "private.md\n# team rules\n";
    host.vault.root.write(".gitignore", rules).unwrap();
    host.init_remote();
    host.edit_commit("first.md", "one");
    host.op("push", &rpc).unwrap();

    receiver.init_remote();
    assert_eq!(receiver.git("git_status", Value::Null).unwrap(), json!([]));
    receiver.op("pull", &rpc).unwrap();
    assert_eq!(
        receiver.vault.root.read(".gitignore").unwrap(),
        rules.as_bytes()
    );
    receiver
        .vault
        .root
        .write("private.md", "local only")
        .unwrap();
    assert_eq!(receiver.git("git_status", Value::Null).unwrap(), json!([]));
    host.edit_commit("first.md", "two");
    host.op("push", &rpc).unwrap();
    receiver.op("pull", &rpc).unwrap();
    assert_eq!(receiver.vault.read("first.md").unwrap().text, "two");
    assert_eq!(
        receiver.vault.read("private.md").unwrap().text,
        "local only"
    );

    custom.init_remote();
    let transfer = custom
        .vault
        .git_transfer(&custom.path, custom.plan("pull"), rpc)
        .unwrap();
    let local = "# user rules\n".repeat(10);
    custom.vault.root.write(".gitignore", &local).unwrap();
    assert_eq!(
        custom.vault.git_apply(&custom.path, transfer),
        Err("git_dirty")
    );
    assert!(!custom.vault.root.exists("first.md"));
    assert_eq!(
        custom.vault.root.read(".gitignore").unwrap(),
        local.as_bytes()
    );
}

#[test]
fn push_fetch_pull_and_remote_branch_round_trip() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    let first = a.edit_commit("云端.md", "first");
    a.op("push", &rpc).unwrap();
    assert_eq!(a.git("git_r_upstream", Value::Null).unwrap(), "origin/main");
    a.op("push", &rpc).unwrap();
    b.op("fetch", &rpc).unwrap();
    assert!(!b.vault.root.exists("云端.md"));
    assert_eq!(b.op("pull", &rpc).unwrap()["id"], first);
    assert_eq!(b.vault.read("云端.md").unwrap().text, "first");
    let second = a.edit_commit("云端.md", "second");
    assert_eq!(
        a.git("git_r_ahead_behind", Value::Null).unwrap()["ahead"],
        1
    );
    a.op("push", &rpc).unwrap();
    b.op("fetch", &rpc).unwrap();
    assert_eq!(
        b.git("git_r_ahead_behind", Value::Null).unwrap()["behind"],
        1
    );
    assert_eq!(b.op("pull", &rpc).unwrap()["id"], second);
    assert_eq!(b.op("pull", &rpc).unwrap()["status"], "current");
    a.git("git_r_branch_create", json!({"name":"lab/draft"}))
        .unwrap();
    a.edit_commit("另一个.md", "branch");
    a.op("push", &rpc).unwrap();
    b.op("fetch", &rpc).unwrap();
    b.git(
        "git_r_checkout",
        json!({"refName":"origin/lab/draft","remote":true}),
    )
    .unwrap();
    assert_eq!(b.vault.read("另一个.md").unwrap().text, "branch");
    assert_eq!(
        b.git("git_r_upstream", Value::Null).unwrap(),
        "origin/lab/draft"
    );
    assert_eq!(
        b.git("git_open", Value::Null).unwrap()["branch"],
        "lab/draft"
    );
}

#[test]
fn diverged_merge_keeps_notes_intact_until_every_choice_is_verified() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.edit_commit("笔记.md", "base");
    a.op("push", &rpc).unwrap();
    b.op("pull", &rpc).unwrap();
    let ours = b.edit_commit("笔记.md", "ours");
    let theirs = a.edit_commit("笔记.md", "theirs");
    a.op("push", &rpc).unwrap();
    assert_eq!(b.op("pull", &rpc), Err("git_non_ff"));
    assert_eq!(b.op("push", &rpc), Err("git_non_ff"));
    let plan = b.plan("merge");
    let review = b.sync_git(&plan, &rpc).unwrap();
    assert_eq!(review["status"], "conflicts");
    assert_eq!(review["conflicts"][0]["ours"]["text"], "ours");
    assert_eq!(review["conflicts"][0]["theirs"]["text"], "theirs");
    assert_eq!(b.vault.read("笔记.md").unwrap().text, "ours");
    assert_eq!(b.git("git_status", Value::Null).unwrap(), json!([]));
    let resolve = |tip: &str, side: &str| {
        b.git(
            "git_r_finish",
            json!({
                "tip":tip, "plan":plan, "choices":{"笔记.md":side}
            }),
        )
    };
    assert_eq!(resolve(&ours, "theirs"), Err("git_changed"));
    assert_eq!(resolve(&theirs, "wrong"), Err("git_changed"));
    b.vault.root.write("笔记.md", "new edit").unwrap();
    assert_eq!(resolve(&theirs, "theirs"), Err("git_dirty"));
    assert_eq!(b.vault.read("笔记.md").unwrap().text, "new edit");
    b.vault.root.write("笔记.md", "ours").unwrap();
    let merged = resolve(&theirs, "theirs").unwrap();
    assert_eq!(merged["status"], "merged");
    assert_eq!(b.vault.read("笔记.md").unwrap().text, "theirs");
    let repo = git2::Repository::open(b.path.join("notes")).unwrap();
    let head = repo.head().unwrap().peel_to_commit().unwrap();
    assert_eq!(head.parent_id(0).unwrap().to_string(), ours);
    assert_eq!(head.parent_id(1).unwrap().to_string(), theirs);
    assert_eq!(resolve(&theirs, "ours"), Err("git_changed"));
    b.op("push", &rpc).unwrap();
    a.op("pull", &rpc).unwrap();
}

#[test]
fn manual_merge_reads_the_complete_reviewed_note_and_commits_the_exact_result() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.vault.root.write("other.md", "unchanged").unwrap();
    a.edit_commit("笔记.md", "base");
    a.op("push", &rpc).unwrap();
    b.op("pull", &rpc).unwrap();
    let mine = format!("{}本地\n", "原文".repeat(1400));
    let remote = format!("{}远端\n", "原文".repeat(1400));
    b.vault.root.write("笔记.md", &mine).unwrap();
    let ours = b.edit_commit("extra.md", "local");
    a.vault.root.write("笔记.md", &remote).unwrap();
    let theirs = a.edit_commit("incoming.md", "remote");
    a.op("push", &rpc).unwrap();
    let plan = b.plan("merge");
    let report = b.sync_git(&plan, &rpc).unwrap();
    assert_eq!(report["conflicts"][0]["ours"]["truncated"], true);
    let read = |path: &str, tip: &str| {
        b.git(
            "git_r_conflict_text",
            json!({"plan":plan,"tip":tip,"path":path}),
        )
    };
    assert_eq!(read("other.md", &theirs), Err("git_changed"));
    assert_eq!(read("../笔记.md", &theirs), Err("git_layout"));
    assert_eq!(read(".gitignore", &theirs), Err("git_layout"));
    assert_eq!(read("笔记.md", &ours), Err("git_changed"));
    let versions = read("笔记.md", &theirs).unwrap();
    assert_eq!(versions["ours"], mine);
    assert_eq!(versions["theirs"], remote);
    assert!(!b.vault.root.exists("incoming.md"));
    let finish = |choice: Value, message: &str| {
        b.git(
            "git_r_finish",
            json!({
                "plan":plan, "tip":theirs, "choices":{"笔记.md":choice}, "message":message
            }),
        )
    };
    for invalid in [
        json!({"text":"\0"}),
        json!({"text":"\n  "}),
        json!({"text":"x","path":"other.md"}),
    ] {
        assert_eq!(finish(invalid, ""), Err("operation"));
    }
    assert_eq!(
        finish(json!({"text":"a".repeat(MAX_NOTE + 1)}), ""),
        Err("too_large")
    );
    let edited = json!({"text":format!("{mine}保留两方\n{remote}")});
    assert_eq!(finish(edited.clone(), "\0"), Err("operation"));
    assert_eq!(finish(edited.clone(), &"字".repeat(3000)), Err("operation"));
    assert_eq!(b.vault.read("笔记.md").unwrap().text, mine);
    assert_eq!(b.git("git_status", Value::Null).unwrap(), json!([]));
    b.vault.root.write("笔记.md", "changed outside").unwrap();
    assert_eq!(read("笔记.md", &theirs), Err("git_dirty"));
    assert_eq!(finish(edited.clone(), "保护编辑"), Err("git_dirty"));
    assert_eq!(b.vault.read("笔记.md").unwrap().text, "changed outside");
    b.vault.root.write("笔记.md", &mine).unwrap();
    let merged = finish(edited.clone(), "  合并两份记录  ").unwrap();
    assert_eq!(merged["status"], "merged");
    assert_eq!(b.vault.read("笔记.md").unwrap().text, edited["text"]);
    assert_eq!(b.vault.read("incoming.md").unwrap().text, "remote");
    assert_eq!(b.git("git_status", Value::Null).unwrap(), json!([]));
    let repo = git2::Repository::open(b.path.join("notes")).unwrap();
    let head = repo.head().unwrap().peel_to_commit().unwrap();
    assert_eq!(head.message(), Some("合并两份记录"));
    assert_eq!(head.parent_id(0).unwrap().to_string(), ours);
    assert_eq!(head.parent_id(1).unwrap().to_string(), theirs);
    assert_eq!(read("笔记.md", &theirs), Err("git_changed"));
    assert_eq!(finish(edited.clone(), "重复"), Err("git_changed"));
    b.op("push", &rpc).unwrap();
    a.op("pull", &rpc).unwrap();
    assert_eq!(a.vault.read("笔记.md").unwrap().text, edited["text"]);
}

#[test]
fn manual_merge_cannot_rewrite_an_asset_or_board_as_plain_text() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.edit_commit("board.canvas", "{}");
    a.op("push", &rpc).unwrap();
    b.op("pull", &rpc).unwrap();
    b.edit_commit("board.canvas", "{\"v\":1}");
    let tip = a.edit_commit("board.canvas", "{\"v\":2}");
    a.op("push", &rpc).unwrap();
    let plan = b.plan("merge");
    assert_eq!(b.sync_git(&plan, &rpc).unwrap()["status"], "conflicts");
    for path in ["board.canvas", "photo.png"] {
        assert_eq!(
            b.git(
                "git_r_conflict_text",
                json!({"plan":plan,"tip":tip,"path":path})
            ),
            Err("git_layout")
        );
    }
    assert_eq!(
        b.git(
            "git_r_finish",
            json!({"plan":plan,"tip":tip,"choices":{"board.canvas":{"text":"manual"}}})
        ),
        Err("operation")
    );
    assert_eq!(b.vault.root.read("board.canvas").unwrap(), b"{\"v\":1}");
    assert_eq!(b.git("git_status", Value::Null).unwrap(), json!([]));
}

#[test]
fn plan_and_network_errors_cannot_replay_or_apply_over_pending_edits() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.edit_commit("a.md", "base");
    let mut forged = a.plan("push");
    forged.url = "https://invalid.invalid/test".into();
    let unexpected: Rpc = Arc::new(|_| panic!("unapproved destination"));
    assert_eq!(a.sync_git(&forged, &unexpected), Err("git_changed"));
    let count = Arc::new(AtomicU64::new(0));
    let posts = count.clone();
    let target = rpc.clone();
    let timeout: Rpc = Arc::new(move |req| {
        if req.body.is_none() {
            return target(req);
        }
        posts.fetch_add(1, Ordering::SeqCst);
        Err("git_check_push")
    });
    assert_eq!(a.op("push", &timeout), Err("git_check_push"));
    assert_eq!(count.load(Ordering::SeqCst), 1);
    a.op("push", &rpc).unwrap();
    let transfer = b
        .vault
        .git_transfer(&b.path, b.plan("pull"), rpc.clone())
        .unwrap();
    b.vault.root.write("a.md", "external change").unwrap();
    assert_eq!(b.vault.git_apply(&b.path, transfer), Err("git_dirty"));
    assert_eq!(b.vault.read("a.md").unwrap().text, "external change");
    let bad_ad: Rpc = Arc::new(|_| Ok(b"not a git response".to_vec()));
    assert_eq!(a.op("fetch", &bad_ad), Err("git_protocol"));
}

#[test]
fn rejected_or_unacknowledged_push_must_not_create_tracking_state() {
    let f = Fixture::new();
    let rpc = server(&f.path);
    f.init_remote();
    f.edit_commit("a.md", "ours");
    let test_reply = |status: &str| {
        let target = rpc.clone();
        let mut response = b"000eunpack ok\n".to_vec();
        if !status.is_empty() {
            response.extend_from_slice(format!("{:04x}{status}", status.len() + 4).as_bytes());
        }
        response.extend_from_slice(b"0000");
        let reply: Rpc = Arc::new(move |req| {
            if req.body.is_none() {
                return target(req);
            }
            Ok(response.clone())
        });
        let result = f.op("push", &reply);
        assert!(f.git("git_r_upstream", Value::Null).unwrap().is_null());
        assert_eq!(
            f.git("git_r_branch_list", Value::Null)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        result
    };
    assert_eq!(
        test_reply("ng refs/heads/main denied\n"),
        Err("git_rejected")
    );
    assert_eq!(test_reply("ok refs/heads/other\n"), Err("git_check_push"));
    assert_eq!(test_reply(""), Err("git_check_push"));
    f.op("push", &rpc).unwrap();
}

#[test]
fn merge_distinct_edits_and_review_delete_modify_conflict() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.edit_commit("both.md", "original");
    a.op("push", &rpc).unwrap();
    b.op("pull", &rpc).unwrap();
    a.edit_commit("first.md", "on server");
    a.op("push", &rpc).unwrap();
    b.edit_commit("second.md", "on phone");
    assert_eq!(b.op("merge", &rpc).unwrap()["status"], "merged");
    assert_eq!(b.vault.read("first.md").unwrap().text, "on server");
    assert_eq!(b.vault.read("second.md").unwrap().text, "on phone");
    b.op("push", &rpc).unwrap();
    a.op("pull", &rpc).unwrap();
    a.vault.root.remove_file("both.md").unwrap();
    let deleted = a.edit_commit("first.md", "deleted both");
    a.op("push", &rpc).unwrap();
    b.edit_commit("both.md", "just edited");
    let plan = b.plan("merge");
    let review = b.sync_git(&plan, &rpc).unwrap();
    assert_eq!(review["status"], "conflicts");
    assert_eq!(review["conflicts"][0]["ours"]["text"], "just edited");
    assert_eq!(review["conflicts"][0]["theirs"], Value::Null);
    let full = b
        .git(
            "git_r_conflict_text",
            json!({"plan":plan,"tip":deleted,"path":"both.md"}),
        )
        .unwrap();
    assert_eq!(full, json!({"ours":"just edited","theirs":null}));
    assert_eq!(b.vault.read("both.md").unwrap().text, "just edited");
    let finish = |side: &str| {
        b.git(
            "git_r_finish",
            json!({
                "plan":plan,"tip":deleted,"choices":{"both.md":side}
            }),
        )
    };
    assert_eq!(finish("theirs").unwrap()["status"], "merged");
    assert!(!b.vault.root.exists("both.md"));
    assert_eq!(b.git("git_status", Value::Null).unwrap(), json!([]));
}

#[test]
fn stale_plan_stops_before_rpc_and_old_download_cannot_apply_after_changing_origin() {
    let a = Fixture::new();
    let b = Fixture::new();
    let rpc = server(&a.path);
    a.init_remote();
    b.init_remote();
    a.edit_commit("a.md", "one");
    let stale = a.plan("push");
    a.edit_commit("a.md", "two");
    let never: Rpc = Arc::new(|_| panic!("stale request"));
    assert_eq!(a.sync_git(&stale, &never), Err("git_changed"));
    a.op("push", &rpc).unwrap();
    let planned = b.plan("pull");
    let downloaded = b.vault.git_transfer(&b.path, planned.clone(), rpc).unwrap();
    b.git(
        "git_r_remote_set_url",
        json!({"name":"origin","url":"https://other.example.invalid/notes.git"}),
    )
    .unwrap();
    assert_eq!(b.sync_git(&planned, &never), Err("git_changed"));
    assert_eq!(b.vault.git_apply(&b.path, downloaded), Err("git_changed"));
    assert!(!b.vault.root.exists("a.md"));
}

#[test]
fn checkout_rejects_unsupported_remote_files_before_touching_any_note() {
    let f = Fixture::new();
    let rpc = server(&f.path);
    f.init_remote();
    let upstream = git2::Repository::open_bare(f.path.join("server.git")).unwrap();
    let signature = git2::Signature::now("QA", "qa@example.invalid").unwrap();
    for (name, mode) in [
        ("link.md", 0o120000),
        (".gitmodules", 0o100644),
        (".hidden.md", 0o100644),
        ("private.bin", 0o100644),
    ] {
        let mut tree = upstream.treebuilder(None).unwrap();
        let blob = upstream.blob(b"test content").unwrap();
        tree.insert("valid.md", blob, 0o100644).unwrap();
        tree.insert(name, blob, mode).unwrap();
        let next = upstream.find_tree(tree.write().unwrap()).unwrap();
        let id = upstream
            .commit(None, &signature, &signature, "fixture", &next, &[])
            .unwrap();
        upstream
            .reference("refs/heads/main", id, true, "fixture")
            .unwrap();
        assert_eq!(f.op("pull", &rpc), Err("git_layout"), "{name}");
        assert!(!f.vault.root.exists("valid.md"));
        assert!(!f.vault.root.exists(name));
    }
}
