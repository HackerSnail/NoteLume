use super::*;
use std::fs;
use std::path::PathBuf;

#[path = "git_sync_tests.rs"]
mod git_sync;

#[test]
fn picker_starts_at_an_existing_vault_directory_without_creating_or_traversing() {
    let f = Fixture::new();
    let root = f.path.join("notes");
    fs::create_dir_all(root.join("报告/样本 #1")).unwrap();
    fs::write(root.join("报告/样本 #1/a.md"), "测试").unwrap();
    fs::write(root.join("b.canvas"), "{}").unwrap();
    fs::write(root.join("x.bin"), "无关文件").unwrap();
    let dir = |path| f.vault.picker_directory(path);
    assert_eq!(dir(""), Ok(String::new()));
    assert_eq!(dir("b.canvas"), Ok(String::new()));
    assert_eq!(dir("报告/样本 #1/a.md"), Ok("报告/样本 #1".into()));
    assert_eq!(dir("报告/样本 #1"), Ok("报告/样本 #1".into()));
    for path in [
        "absent/a.md",
        "/a.md",
        "C:/a.md",
        "../x.md",
        ".git",
        "x.bin",
    ] {
        assert!(dir(path).is_err(), "{path}");
    }
    assert!(!root.join("absent").exists());
    assert_eq!(
        Vault::scratch(&f.private, 1).unwrap().picker_directory(""),
        Err("unsupported")
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("报告"), root.join("alias")).unwrap();
        assert!(dir("alias").is_err());
        assert!(dir("alias/样本 #1/a.md").is_err());
    }
}

#[test]
fn qd_reads_granted_data_and_libraries_without_leaving_the_document_folder() {
    let f = Fixture::new();
    let notes = f.path.join("notes");
    fs::create_dir_all(notes.join("报告/图")).unwrap();
    fs::create_dir_all(notes.join("报告/.git")).unwrap();
    fs::create_dir_all(notes.join("Libraries")).unwrap();
    fs::write(notes.join("报告/图/a.txt"), "已验证数据").unwrap();
    fs::write(notes.join("报告/图/reader.qd"), ".read {a.txt}").unwrap();
    fs::write(notes.join("报告/.git/b.txt"), "不可见").unwrap();
    fs::write(notes.join("报告/secret.key"), "不可见").unwrap();
    fs::write(notes.join("other.md"), "不可见").unwrap();
    fs::write(
        notes.join("Libraries/paper.qd"),
        ".function {greet}\n    who:\n    欢迎 .who",
    )
    .unwrap();
    let run = |md: &str, allow| {
        qd_inputs::evaluate(
            &f.vault,
            &f.private,
            md.to_owned(),
            Some("报告".to_owned()),
            allow,
        )
        .unwrap()
    };
    let doc = ".include {图/reader.qd}\n\n.include {paper}\n\n.greet {你}";
    let v = run(doc, true);
    let text = v["expanded"].as_str().unwrap();
    assert!(
        text.contains("已验证数据") && text.contains("欢迎 你"),
        "{v}"
    );
    assert_eq!(v["diagnostics"], serde_json::json!([]));
    let disabled = run(doc, false);
    assert!(!disabled["expanded"]
        .as_str()
        .unwrap()
        .contains("已验证数据"));
    assert!(!disabled["diagnostics"].as_array().unwrap().is_empty());
    for path in [
        "../other.md",
        "图/../../other.md",
        "/other.md",
        ".git/b.txt",
        "secret.key",
        "C:/b.txt",
    ] {
        let v = run(&format!(".read {{{path}}}"), true);
        assert!(!v["diagnostics"].as_array().unwrap().is_empty(), "{v}");
        assert!(!v["expanded"].as_str().unwrap().contains("不可见"));
    }
    let v = run(
        ".listfiles {.} recursive:{yes} directories:{no} sortby:{name}",
        true,
    );
    assert!(v["expanded"].as_str().unwrap().contains("图/a.txt"), "{v}");
    assert!(!v["expanded"].as_str().unwrap().contains("secret.key"));
    assert!(!v["expanded"].as_str().unwrap().contains(".git"));
    assert_eq!(
        qd_inputs::evaluate(
            &f.vault,
            &f.private,
            doc.into(),
            Some("../bad".into()),
            true
        ),
        Err("escape")
    );
    fs::write(
        notes.join("报告/large.txt"),
        vec![b'a'; 2 * 1024 * 1024 + 1],
    )
    .unwrap();
    assert!(!run(".read {large.txt}", true)["diagnostics"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn qd_packages_are_read_only_versioned_and_have_no_working_directory_in_the_vault() {
    let f = Fixture::new();
    let src = b"package-result\n\n.read {personal.md}";
    let run = || {
        qd_inputs::evaluate(
            &f.vault,
            &f.private,
            ".include {@atoms/demo:1.0}".into(),
            Some("".into()),
            true,
        )
        .unwrap()
    };
    fs::write(f.path.join("notes/personal.md"), "private document").unwrap();
    assert!(!run()["diagnostics"].as_array().unwrap().is_empty());
    for _ in 0..2 {
        assert_eq!(
            qd_packages::install(&f.private, "demo", "1.0", src).unwrap(),
            "@atoms/demo:1.0"
        );
    }
    assert_eq!(
        qd_packages::install(&f.private, "demo", "1.0", b"changed"),
        Err("qd_changed")
    );
    assert_eq!(qd_packages::load(&f.private, "demo", "2"), Err("not_found"));
    let v = run();
    let out = v["expanded"].as_str().unwrap();
    assert!(
        out.contains("package-result") && !out.contains("private document"),
        "{v}"
    );
    assert!(!v["diagnostics"].as_array().unwrap().is_empty());
}

#[test]
fn plugin_reader_limits_entry_to_an_exact_manifest_and_fingerprint() {
    let f = Fixture::new();
    let root = f.path.join("notes/.notelume-plugins");
    let package = root.join("hello");
    fs::create_dir_all(package.join("lib")).unwrap();
    let manifest = r#"{"id":"hello","name":"Hello","main":"./lib/index.mjs"}"#;
    fs::write(package.join("manifest.json"), manifest).unwrap();
    fs::write(package.join("lib/index.mjs"), "export default {}").unwrap();
    fs::write(package.join("undeclared.js"), "other").unwrap();
    fs::write(root.join("legacy.js"), "").unwrap();
    fs::create_dir_all(f.path.join("notes/notelume-plugins/hello")).unwrap();
    let list = f.vault.list_plugins().unwrap();
    assert_eq!(list["packages"].as_array().unwrap().len(), 1);
    assert_eq!(list["packages"][0]["baseDir"], ".notelume-plugins");
    assert_eq!(list["packages"][0]["mainExists"], true);
    assert_eq!(list["legacyFlat"][0], "legacy.js");
    let main = ".notelume-plugins/hello/lib/index.mjs";
    let before = f.vault.read_plugin(main, manifest).unwrap();
    fs::write(package.join("lib/index.mjs"), "export default {name:'new'}").unwrap();
    let after = f.vault.read_plugin(main, manifest).unwrap();
    assert_ne!(before["fingerprint"], after["fingerprint"]);
    assert_eq!(before["scope"], after["scope"]);
    for path in [
        ".notelume-plugins/hello/undeclared.js",
        ".notelume-plugins/hello/../foo.js",
        "unrelated/hello/main.js",
        ".git/hello/main.js",
        ".notelume-plugins/../main.js",
    ] {
        assert_eq!(f.vault.read_plugin(path, manifest), Err("escape"));
    }
    assert_eq!(f.vault.read_plugin(main, "{}"), Err("conflict"));
    fs::write(package.join("lib/index.mjs"), vec![0; 384 * 1024 + 1]).unwrap();
    assert_eq!(f.vault.read_plugin(main, manifest), Err("too_large"));
    assert_eq!(validate(main), Err("escape"));
}

#[test]
fn reviewed_clip_keeps_old_notes_and_reuses_only_equal_image_bytes() {
    use clip_write::{Asset, Clip};
    let f = Fixture::new();
    let path = "剪藏/手机/文章.md";
    let image = "pasted-0011223344556677.png";
    let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    let commit = |caption: &str| {
        f.vault.commit_clip(
            &f.private,
            Clip {
                path: path.into(),
                content: format!("# {caption}\n\n![图](./assets/{image})"),
                assets: vec![Asset {
                    name: image.into(),
                    data: data.into(),
                }],
            },
        )
    };
    assert_eq!(commit("一").unwrap(), path);
    assert_eq!(commit("二").unwrap(), "剪藏/手机/文章-2.md");
    assert!(f.vault.read(path).unwrap().text.starts_with("# 一"));
    let dir = f.path.join("notes/剪藏/手机/assets");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    fs::write(dir.join(image), b"changed").unwrap();
    assert_eq!(commit("三"), Err("conflict"));
    assert_eq!(fs::read(dir.join(image)).unwrap(), b"changed");
    assert!(f.vault.read("剪藏/手机/文章-3.md").is_err());
}

#[test]
fn reviewed_clip_rejects_invalid_paths_images_and_unreferenced_assets_before_writing() {
    use clip_write::{Asset, Clip};
    let f = Fixture::new();
    let commit = |path: &str, name: &str, content: &str| {
        f.vault.commit_clip(
            &f.private,
            Clip {
                path: path.into(),
                content: content.into(),
                assets: vec![Asset {
                    name: name.into(),
                    data: "PHN2Zy8+".into(),
                }],
            },
        )
    };
    let name = "pasted-0123456789.png";
    assert_eq!(commit("../secret.md", name, "xx"), Err("escape"));
    assert_eq!(commit("clips/test.md", "../bad.png", "xx"), Err("escape"));
    assert_eq!(commit("clips/test.md", name, "text"), Err("escape"));
    assert_eq!(
        commit(
            "clips/test.md",
            name,
            "![x](./assets/pasted-0123456789.png)"
        ),
        Err("clip_image")
    );
    assert!(!f.path.join("notes/clips").exists());
}

struct Fixture {
    path: PathBuf,
    vault: Vault,
    private: Dir,
}

#[test]
fn reconnect_accepts_only_the_same_granted_folder() {
    let f = Fixture::new();
    let uri = Some(f.vault.uri.as_str());
    let name = Some(f.vault.name.as_str());
    assert_eq!(f.vault.check_reconnect(uri, name), Ok(()));
    for (candidate, label) in [
        (Some("file://other/NoteLume"), name),
        (uri, Some("another")),
        (None, name),
        (uri, None),
    ] {
        assert_eq!(
            f.vault.check_reconnect(candidate, label),
            Err("wrong_vault")
        );
    }
    let scratch = Vault::scratch(&f.private, 3).unwrap();
    assert_eq!(scratch.check_reconnect(uri, name), Err("wrong_vault"));
}

#[test]
fn canvas_recovery_paths_cannot_expand_markdown_or_picker_access() {
    for path in ["项目/构思.canvas", "Board.CANVAS"] {
        assert!(is_canvas_path(path));
        assert_eq!(validate(path), Err("escape"));
    }
    for path in [
        "../secret.canvas",
        "/board.canvas",
        ".git/board.canvas",
        "a\\b.canvas",
        "a.png",
        "a.md",
        "a.canvas.js",
        "a.canvas/../b.canvas",
    ] {
        assert!(!is_canvas_path(path), "{path}");
    }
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
fn shared_daily_uses_only_the_local_daily_folder() {
    use files::Request;
    let f = Fixture::new();
    let open = |path: &str| Request::OpenDaily {
        path: path.into(),
        seed: "今天".into(),
    };
    for path in [
        "../escape.md",
        "Other/day.md",
        "day.png",
        ".hidden.md",
        "D:\\day.md",
    ] {
        assert_eq!(open(path).private_daily(&f.private), Err("escape"));
    }
    assert_eq!(Request::Entries.private_daily(&f.private), Err("operation"));
    assert_eq!(open("day.md").private_daily(&f.private).unwrap(), "今天");
    let save = |expected: &str| {
        Request::SaveDaily {
            path: "day.md".into(),
            expected: expected.into(),
            content: "新的内容".into(),
        }
        .private_daily(&f.private)
        .unwrap()
    };
    assert_eq!(save("旧的内容"), false);
    assert_eq!(save("今天"), true);
    assert_eq!(
        open("day.md").private_daily(&f.private).unwrap(),
        "新的内容"
    );
    assert!(f.vault.scan().unwrap().is_empty());
    let scratch = Vault::scratch(&f.private, 1).unwrap();
    assert_eq!(scratch.read("Daily/day.md").unwrap().text, "新的内容");
}

#[test]
fn export_html_streams_images_and_rejects_unrelated_or_changed_files() {
    use export::{Html, Image};
    let f = Fixture::new();
    f.vault.make_dir("插图").unwrap();
    let rel = "插图/下午 3.png";
    f.vault.root.write(rel, [0_u8, 255, 2, 3]).unwrap();
    let stamp = files::stamp(&f.vault.root.symlink_metadata(rel).unwrap()).unwrap();
    let doc = |path: &str| Html {
        name: "故事.slides.html".into(),
        parts: vec!["<img src=\"".into(), "\"><p>内容</p>".into()],
        images: vec![Image {
            path: path.into(),
            stamp: stamp.clone(),
        }],
    };
    let id = "c".repeat(32);
    let (_, mut file) = doc(rel).stage(&f.vault, &f.private, &id).unwrap();
    let mut html = String::new();
    file.read_to_string(&mut html).unwrap();
    assert_eq!(
        html,
        "<img src=\"data:image/png;base64,AP8CAw==\"><p>内容</p>"
    );
    for path in [
        "../outside.png",
        "file:///x.png",
        ".config/x.png",
        "note.md",
    ] {
        assert!(doc(path).stage(&f.vault, &f.private, &id).is_err());
    }
    let mut invalid = doc(rel);
    invalid.name = "../story.html".into();
    assert_eq!(
        invalid.stage(&f.vault, &f.private, &id).unwrap_err(),
        "escape"
    );
    let mut invalid = doc(rel);
    invalid.parts.pop();
    assert_eq!(
        invalid.stage(&f.vault, &f.private, &id).unwrap_err(),
        "operation"
    );
    f.vault.root.write(rel, [1_u8]).unwrap();
    assert_eq!(
        doc(rel).stage(&f.vault, &f.private, &id).unwrap_err(),
        "conflict"
    );
    assert_eq!(f.private.entries().unwrap().count(), 0);
}

#[test]
fn export_zip_preserves_subfolders_images_and_drops_staging_file() {
    use export::{Archive, Format};
    let f = Fixture::new();
    let mut writer = Archive::new(&f.private, "1".repeat(32), Format::Markdown).unwrap();
    assert_eq!(f.private.entries().unwrap().count(), 0);
    f.vault.make_dir("图片").unwrap();
    let bytes = [0_u8, 255, 2, 3];
    f.vault.root.write("图片/示意图.png", bytes).unwrap();
    let md = "# 作品\n![图](../图片/示意图.png)";
    writer.text("资料/笔记.md", md).unwrap();
    writer
        .images(&f.vault, vec!["图片/示意图.png".into()])
        .unwrap();
    let mut zip = zip::ZipArchive::new(writer.finish().unwrap()).unwrap();
    assert_eq!(zip.len(), 2);
    let mut note = String::new();
    zip.by_name("资料/笔记.md")
        .unwrap()
        .read_to_string(&mut note)
        .unwrap();
    assert_eq!(note, md);
    let mut image = Vec::new();
    zip.by_name("图片/示意图.png")
        .unwrap()
        .read_to_end(&mut image)
        .unwrap();
    assert_eq!(image, bytes);
    assert!(f.vault.scan().unwrap().is_empty());
    assert_eq!(f.private.entries().unwrap().count(), 0);
}

#[test]
fn export_zip_rejects_collisions_escapes_and_incomplete_sites() {
    use export::{Archive, Format};
    let f = Fixture::new();
    let mut site = Archive::new(&f.private, "2".repeat(32), Format::Site).unwrap();
    for path in [
        "../a.html",
        "/a.html",
        "note/.git/a.html",
        "a\\b.html",
        "C:/a.html",
        "a.js",
    ] {
        assert!(site.text(path, "").is_err(), "{path}");
    }
    for path in ["../a.png", ".git/config", "a.md", "file:///a.png"] {
        assert!(site.images(&f.vault, vec![path.into()]).is_err());
    }
    site.text("notes/Index.html", "<article>Page</article>")
        .unwrap();
    assert_eq!(site.text("notes/index.html", "shadow"), Err("exists"));
    assert!(site.finish().is_err());
    let mut site = Archive::new(&f.private, "3".repeat(32), Format::Site).unwrap();
    for path in [
        "notes/index.html",
        "index.html",
        "search.html",
        "search-index.json",
        "assets/site.css",
    ] {
        site.text(path, "payload").unwrap();
    }
    f.vault.root.write("图 A.png", [11_u8, 12]).unwrap();
    site.images(&f.vault, vec!["图 A.png".into()]).unwrap();
    let mut zip = zip::ZipArchive::new(site.finish().unwrap()).unwrap();
    assert_eq!(zip.len(), 6);
    assert_eq!(zip.by_name("notes/图 A.png").unwrap().size(), 2);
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
    let mut expected = std::collections::BTreeMap::new();
    for n in 0..500 {
        let folder = format!("行程/第 {} 天", n / 50);
        if n % 50 == 0 {
            f.vault.root.create_dir_all(&folder).unwrap();
        }
        let path = format!("{folder}/笔记 {n}.md");
        let text = format!(
            "\u{feff}# 第 {n} 段\r\n\r\n{}\r\n",
            "山间小路 🌲 #游记 [[河湾]] ".repeat(32)
        );
        f.vault.root.write(&path, &text).unwrap();
        expected.insert(path, text);
    }
    let start = std::time::Instant::now();
    let paths = f.vault.scan().unwrap();
    let scan = start.elapsed();
    assert!(paths.iter().eq(expected.keys()));
    assert_eq!(f.vault.read(".app/config.md").err(), Some("escape"));
    let start = std::time::Instant::now();
    let list = f.request(json!({"action":"entries"})).unwrap();
    let entries = start.elapsed();
    let names: Vec<_> = list
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["fileKind"] == "md")
        .map(|entry| entry["path"].as_str().unwrap())
        .collect();
    assert_eq!(names.len(), paths.len());
    let start = std::time::Instant::now();
    for batch in names.chunks(48) {
        let response = f.request(json!({"action":"batch","paths":batch})).unwrap();
        let docs = response.as_array().unwrap();
        assert_eq!(docs.len(), batch.len());
        for (doc, &path) in docs.iter().zip(batch) {
            assert_eq!(doc["path"], path);
            assert_eq!(doc["content"], expected.remove(path).unwrap());
        }
    }
    assert!(expected.is_empty());
    eprintln!(
        "500 notes: scan {scan:?}, entries {entries:?}, 11 batches and byte checks {:?}",
        start.elapsed()
    );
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
fn shared_folder_moves_require_a_new_name_and_verified_bytes() {
    let f = Fixture::new();
    let root = &f.vault.root;
    root.create_dir("sub").unwrap();
    let dest = root.open_dir("sub").unwrap();
    let source = "移动样本.md";
    f.save(source, "Chinese 中文\r\n", None).unwrap();
    let meta = root.symlink_metadata(source).unwrap();
    dest.write("keep.md", "existing").unwrap();
    assert_eq!(
        files::move_exclusive(root, source, &dest, "keep.md", &meta, || {}),
        Err("exists")
    );
    assert_eq!(dest.read("keep.md").unwrap(), b"existing");
    files::move_exclusive(root, source, &dest, "new.md", &meta, || {}).unwrap();
    assert!(!root.exists(source));
    assert_eq!(dest.read("new.md").unwrap(), "Chinese 中文\r\n".as_bytes());
    assert_eq!(dest.entries().unwrap().count(), 2);
}

#[test]
fn shared_folder_move_preserves_concurrent_edits_on_either_side() {
    for change_source in [true, false] {
        let f = Fixture::new();
        let root = &f.vault.root;
        f.save("a.md", "first", None).unwrap();
        let meta = root.symlink_metadata("a.md").unwrap();
        assert_eq!(
            files::move_exclusive(root, "a.md", root, "b.md", &meta, || {
                root.write(if change_source { "a.md" } else { "b.md" }, "other")
                    .unwrap();
            }),
            Err("conflict")
        );
        assert_eq!(
            root.read("a.md").unwrap(),
            if change_source { b"other" } else { b"first" }
        );
        assert_eq!(
            root.read("b.md").unwrap(),
            if change_source { b"first" } else { b"other" }
        );
    }
}

#[test]
fn directory_reservation_never_replaces_an_existing_or_populated_folder() {
    let f = Fixture::new();
    let root = &f.vault.root;
    root.create_dir("a").unwrap();
    root.create_dir("b").unwrap();
    root.write("a/test.md", "original").unwrap();
    let meta = root.symlink_metadata("a").unwrap();
    assert_eq!(
        files::move_exclusive(root, "a", root, "b", &meta, || {}),
        Err("exists")
    );
    assert!(files::move_exclusive(root, "a", root, "c", &meta, || {
        root.write("c/other.md", "other").unwrap();
    })
    .is_err());
    assert_eq!(root.read("c/other.md").unwrap(), b"other");
    assert_eq!(root.read("a/test.md").unwrap(), b"original");
    #[cfg(unix)]
    {
        files::move_exclusive(root, "a", root, "d", &meta, || {}).unwrap();
        assert_eq!(root.read("d/test.md").unwrap(), b"original");
    }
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
fn vault_trash_restores_exactly_one_entry_and_never_overwrites() {
    let f = Fixture::new();
    let request = |r| f.request(r);
    let list = || request(json!({"action":"listTrash"})).unwrap();
    assert_eq!(list(), json!([]));
    let path = "work/notes/一.md";
    f.vault.make_dir("work/notes").unwrap();
    f.save(path, "recover me", None).unwrap();
    request(json!({"action":"trash","path":path})).unwrap();
    let mut item = list()[0].clone();
    assert_eq!(item["path"], path);
    assert_eq!(item["folder"], false);
    item["action"] = json!("restoreTrash");
    let mut forged = item.clone();
    forged["id"] = json!("../work");
    assert_eq!(request(forged), Err("escape"));
    for key in ["path", "stamp"] {
        let mut forged = item.clone();
        forged[key] = json!("other.md");
        assert_eq!(request(forged), Err("conflict"));
    }
    f.save(path, "other", None).unwrap();
    assert_eq!(request(item.clone()), Err("exists"));
    assert_eq!(f.vault.read(path).unwrap().text, "other");
    f.vault
        .root
        .rename(path, &f.vault.root, "other.md")
        .unwrap();
    f.vault.root.remove_dir("work/notes").unwrap();
    request(item).unwrap();
    assert_eq!(f.vault.read(path).unwrap().text, "recover me");
    assert_eq!(list(), json!([]));
    assert_eq!(f.vault.read("other.md").unwrap().text, "other");
}

#[test]
fn restore_under_another_name_is_exclusive_and_bound_to_the_original_bucket() {
    let f = Fixture::new();
    let dir = &f.vault.root;
    f.vault.make_dir("项目").unwrap();
    for (leaf, alternate) in [
        ("冲突.md", "已恢复.md"),
        ("图.canvas", "图-2.canvas"),
        ("照片.jpg", "照片-2.JPG"),
    ] {
        let path = format!("项目/{leaf}");
        let dest = format!("项目/{alternate}");
        dir.write(&path, "original").unwrap();
        let tag = files::stamp(&dir.symlink_metadata(&path).unwrap()).unwrap();
        f.request(json!({"action":"trash","path":path,"stamp":tag}))
            .unwrap();
        dir.write(&path, "new").unwrap();
        let mut item = f.request(json!({"action":"listTrash"})).unwrap()[0].clone();
        item["action"] = json!("restoreTrash");
        assert_eq!(f.request(item.clone()), Err("exists"));
        for bad in [
            "../escape.md",
            ".hidden",
            "inner/file.md",
            "C:restored.md",
            "",
        ] {
            item["name"] = json!(bad);
            assert_eq!(f.request(item.clone()), Err("escape"));
        }
        item["name"] = json!("fake.gif");
        assert_eq!(f.request(item.clone()), Err("unsupported"));
        item["name"] = json!(alternate);
        let mut changed = item.clone();
        changed["stamp"] = json!("obsolete");
        assert_eq!(f.request(changed), Err("conflict"));
        dir.write(&dest, "competing").unwrap();
        assert_eq!(f.request(item.clone()), Err("exists"));
        assert_eq!(dir.read(&dest).unwrap(), b"competing");
        dir.remove_file(&dest).unwrap();
        assert_eq!(f.request(item.clone()).unwrap(), dest);
        assert_eq!(dir.read(&path).unwrap(), b"new");
        assert_eq!(dir.read(&dest).unwrap(), b"original");
        assert!(f.request(item).is_err());
        assert_eq!(f.request(json!({"action":"listTrash"})).unwrap(), json!([]));
    }
}

#[test]
fn renamed_trash_folder_does_not_merge_into_an_existing_tree() {
    let f = Fixture::new();
    f.vault.make_dir("父/资料/子").unwrap();
    f.save("父/资料/子/旧.md", "old", None).unwrap();
    f.request(json!({"action":"trash","path":"父/资料","folder":true}))
        .unwrap();
    f.vault.make_dir("父/资料").unwrap();
    f.save("父/资料/新.md", "new", None).unwrap();
    let mut item = f.request(json!({"action":"listTrash"})).unwrap()[0].clone();
    item["action"] = json!("restoreTrash");
    assert_eq!(f.request(item.clone()), Err("exists"));
    item["name"] = json!("资料-2");
    assert_eq!(f.request(item).unwrap(), "父/资料-2");
    assert_eq!(f.vault.read("父/资料-2/子/旧.md").unwrap().text, "old");
    assert_eq!(f.vault.read("父/资料/新.md").unwrap().text, "new");
    assert!(!f.vault.root.exists("父/资料/子"));
}

#[test]
fn vault_trash_treats_a_folder_as_one_item_and_leaves_unrelated_entries_alone() {
    let f = Fixture::new();
    let root = &f.vault.root;
    f.vault.make_dir("nested/project/empty").unwrap();
    f.save("nested/project/原稿.md", "folder contents", None)
        .unwrap();
    assert_eq!(
        f.request(json!({"action":"trash","path":"nested/project"})),
        Err("escape")
    );
    f.request(json!({"action":"trash","path":"nested/project","folder":true}))
        .unwrap();
    root.write(".trash/other.md", "unrelated").unwrap();
    let items = f.request(json!({"action":"listTrash"})).unwrap();
    assert_eq!(items.as_array().unwrap().len(), 1);
    let mut item = items[0].clone();
    assert_eq!(item["folder"], true);
    assert_eq!(item["path"], "nested/project");
    item["action"] = json!("restoreTrash");
    f.request(item).unwrap();
    assert!(root.exists("nested/project/empty"));
    assert_eq!(
        f.vault.read("nested/project/原稿.md").unwrap().text,
        "folder contents"
    );
    assert_eq!(root.read(".trash/other.md").unwrap(), b"unrelated");
}

#[test]
fn attachments_deduplicate_and_stale_trash_does_not_delete_new_bytes() {
    let f = Fixture::new();
    let path = "assets/test.gif";
    let clear = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    let dark = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUQAOw==";
    let first = f.vault.import(path, clear).unwrap();
    assert_eq!(first, path);
    let other = f.vault.import(path, dark).unwrap();
    assert_ne!(first, other);
    assert_eq!(f.vault.import(path, dark).unwrap(), other);
    assert_eq!(
        f.request(json!({"action":"readImage","path":path})),
        Ok(json!(format!("data:image/gif;base64,{clear}")))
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
fn picker_and_file_drop_check_image_format_before_creating_any_directory() {
    let f = Fixture::new();
    for (name, data) in [
        ("not-an-image.png", "AQID"),
        (
            "mismatch.jpg",
            "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
        ),
        ("not-svg.svg", "PGh0bWw+PC9odG1sPg=="),
        ("empty.webp", ""),
    ] {
        assert_eq!(
            f.request(json!({"action":"import","path":format!("new/{name}"),"data":data})),
            Err("image_format")
        );
    }
    assert!(!f.vault.root.exists("new"));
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
