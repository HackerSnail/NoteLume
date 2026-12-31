//! Local Git operations in the active Picker grant. No parent discovery, gitfiles,
//! external object stores or shell commands. The UI only sees its virtual root.
use super::*;
use git2::{BranchType, DiffOptions, ErrorCode, Oid, Repository, RepositoryState, Status};
use serde_json::{json, Value};

const INITIAL_IGNORE: &[u8] = b".notelume-backup/\n.notelume-ai/\n.trash/\n.notelume-*.tmp\n";

#[path = "git_remote.rs"]
pub(super) mod remote;
#[path = "git_transport.rs"]
pub(super) mod transport;

fn git_err(e: git2::Error) -> &'static str {
    match e.code() {
        ErrorCode::Exists => "exists",
        ErrorCode::NotFound | ErrorCode::UnbornBranch => "git_no_head",
        ErrorCode::Locked => "busy",
        ErrorCode::Owner => "git_owner",
        ErrorCode::Conflict | ErrorCode::Modified | ErrorCode::Unmerged => "git_dirty",
        _ => "git_error",
    }
}

// The Documents provider, not the application UID, owns the files returned
// by the picker. Tell only this bundled libgit2 instance about the exact
// currently verified directory, using its own private config. Never modify
// a user's Git settings or disable ownership checks.
#[cfg(target_env = "ohos")]
fn picker_git_config(home: &Path, path: &Path, root: &Dir) -> Result<()> {
    let config_dir =
        crate::note_storage::private_dir(&home.join("git-config")).map_err(|_| "io")?;
    let dir = Dir::open_ambient_dir(&config_dir, cap_std::ambient_authority()).map_err(io_error)?;
    let canonical = path.canonicalize().map_err(io_error)?;
    same_dir(root, &canonical)?;
    let name = canonical.to_str().ok_or("encoding")?;
    if !name.starts_with('/') || name.len() < 2 || name.chars().any(char::is_control) {
        return Err("git_layout");
    }
    let escaped = name.replace('\\', "\\\\").replace('"', "\\\"");
    let text = format!("[safe]\n\tdirectory = \"{escaped}\"\n");
    store_private(&dir, ".gitconfig", text.as_bytes())?;
    // SAFETY: Bridge::git serializes all libgit2 calls in the HAP.
    // This code never runs in the desktop process or threaded host tests.
    unsafe {
        git2::opts::set_search_path(git2::ConfigLevel::Global, config_dir.as_path())
            .map_err(git_err)?;
    }
    Ok(())
}

fn string<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or("operation")
}

fn same_dir(root: &Dir, path: &Path) -> Result<()> {
    if !path.symlink_metadata().map_err(io_error)?.is_dir() {
        return Err("escape");
    }
    let dir = Dir::open_ambient_dir(path, cap_std::ambient_authority()).map_err(io_error)?;
    let a = root.dir_metadata().map_err(io_error)?;
    let b = dir.dir_metadata().map_err(io_error)?;
    if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
        return Err("stale");
    }
    Ok(())
}

// Reject linked worktrees, nested repositories and symbolic links before passing
// a path to libgit2. A vault is never a general-purpose Git working directory.
fn check_tree(dir: &Dir, prefix: &str, depth: usize, count: &mut usize) -> Result<()> {
    if depth > MAX_DEPTH {
        return Err("too_large");
    }
    for e in dir.entries().map_err(io_error)? {
        *count += 1;
        if *count > MAX_ENTRIES {
            return Err("too_large");
        }
        let e = e.map_err(io_error)?;
        let name = e.file_name().into_string().map_err(|_| "encoding")?;
        let path = format!("{prefix}{name}");
        if matches!(
            path.as_str(),
            ".git/commondir"
                | ".git/gitdir"
                | ".git/objects/info/alternates"
                | ".git/objects/info/http-alternates"
                | ".git/modules"
                | ".git/worktrees"
                | ".gitmodules"
        ) || (depth != 0 && name.eq_ignore_ascii_case(".git"))
        {
            return Err("git_layout");
        }
        let ty = e.file_type().map_err(io_error)?;
        if ty.is_dir() {
            let next = dir.open_dir_nofollow(&name).map_err(io_error)?;
            check_tree(&next, &format!("{path}/"), depth + 1, count)?;
        } else if !ty.is_file() {
            return Err("git_layout");
        }
    }
    Ok(())
}

fn validate_config(meta: &Dir) -> Result<()> {
    let bytes = read_limited(meta, "config", 1024 * 1024)?;
    let content = std::str::from_utf8(&bytes).map_err(|_| "encoding")?;
    for line in content.lines() {
        let norm = line.trim().to_ascii_lowercase();
        if norm.starts_with('[')
            && ["include", "url"]
                .iter()
                .any(|section| norm[1..].trim_start().starts_with(section))
        {
            return Err("git_layout");
        }
        let key = norm.split(['=', ' ', '\t']).next().unwrap_or_default();
        if matches!(
            key,
            "worktree"
                | "excludesfile"
                | "attributesfile"
                | "hookspath"
                | "fsmonitor"
                | "alternaterefscommand"
        ) || norm.ends_with('\\')
        {
            return Err("git_layout");
        }
    }
    Ok(())
}

fn eligible(path: &str) -> bool {
    (path == ".gitignore" || files::kind(path).is_ok())
        && !path
            .split('/')
            .any(|part| matches!(part, "target" | "dist" | "node_modules"))
}

fn changes(repo: &Repository) -> Result<Vec<(String, Status)>> {
    let mut opts = git2::StatusOptions::new();
    opts.recurse_untracked_dirs(true)
        .include_untracked(true)
        .include_ignored(false)
        .exclude_submodules(true);
    let statuses = repo.statuses(Some(&mut opts)).map_err(git_err)?;
    let mut result = Vec::new();
    for e in statuses.iter() {
        let path = e.path().ok_or("encoding")?;
        let s = e.status();
        if eligible(path) {
            result.push((path.to_owned(), s));
        } else if !s.is_wt_new() {
            return Err("git_layout");
        }
    }
    Ok(result)
}

fn describe((path, s): &(String, Status)) -> Value {
    let staged = s.intersects(
        Status::INDEX_NEW
            | Status::INDEX_MODIFIED
            | Status::INDEX_RENAMED
            | Status::INDEX_DELETED
            | Status::INDEX_TYPECHANGE,
    );
    let kind = if s.is_conflicted() {
        "conflicted"
    } else if s.is_index_new() {
        "new"
    } else if s.is_index_deleted() || s.is_wt_deleted() {
        "deleted"
    } else if s.is_index_renamed() || s.is_wt_renamed() {
        "renamed"
    } else if s.is_wt_new() {
        "untracked"
    } else {
        "modified"
    };
    json!({"path":path,"kind":kind,"staged":staged})
}

fn info(repo: &Repository) -> Value {
    let head = repo.head().ok();
    json!({"isRepo":true,"hasHead":head.is_some(),"branch":head.as_ref().filter(|h| h.is_branch()).and_then(|h| h.shorthand())})
}

fn history(repo: &Repository, limit: usize) -> Result<Value> {
    if repo.head().is_err() {
        return Ok(json!([]));
    }
    let mut walk = repo.revwalk().map_err(git_err)?;
    walk.push_head().map_err(git_err)?;
    walk.set_sorting(git2::Sort::TIME).map_err(git_err)?;
    let mut result = Vec::new();
    for oid in walk.take(limit.min(1000)) {
        let c = repo.find_commit(oid.map_err(git_err)?).map_err(git_err)?;
        let id = c.id().to_string();
        let author = c.author();
        result.push(json!({"id":id,"idShort":&id[..7],"summary":c.summary().unwrap_or_default(),
            "authorName":author.name().unwrap_or_default(),"authorEmail":author.email().unwrap_or_default(),
            "time":c.time().seconds(),"parents":c.parent_ids().map(|id|id.to_string()).collect::<Vec<_>>() }));
    }
    Ok(Value::Array(result))
}

fn identity_config(repo: &Repository) -> Result<git2::Config> {
    git2::Config::open(&repo.path().join("config")).map_err(git_err)
}

fn author(repo: &Repository, args: &Value) -> Result<(String, String)> {
    let config = identity_config(repo)?;
    let get = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(String::from)
            .or_else(|| config.get_string(&format!("user.{key}")).ok())
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
            .ok_or("git_identity")
    };
    Ok((get("name")?, get("email")?))
}

fn commit(repo: &Repository, args: &Value) -> Result<Value> {
    let message = string(args, "message")?.trim();
    if message.is_empty() || message.len() > 8192 {
        return Err("operation");
    }
    let (name, email) = author(repo, args)?;
    let signature = git2::Signature::now(&name, &email).map_err(git_err)?;
    let mut idx = repo.index().map_err(git_err)?;
    if idx.has_conflicts() || repo.state() != RepositoryState::Clean {
        return Err("git_dirty");
    }
    let files = changes(repo)?;
    if files.is_empty() {
        return Err("git_empty");
    }
    if files.len() > 1000 {
        return Err("too_large");
    }
    for (path, status) in files {
        let path = Path::new(&path);
        if status.is_wt_deleted() {
            idx.remove_path(path).map_err(git_err)?;
        } else if !status.is_index_deleted() || status.is_wt_new() {
            idx.add_path(path).map_err(git_err)?;
        }
    }
    let tree_id = idx.write_tree().map_err(git_err)?;
    let tree = repo.find_tree(tree_id).map_err(git_err)?;
    let parent = match repo.head() {
        Ok(head) => Some(head.peel_to_commit().map_err(git_err)?),
        Err(e) if e.code() == ErrorCode::UnbornBranch => None,
        Err(e) => return Err(git_err(e)),
    };
    if parent.as_ref().is_some_and(|c| c.tree_id() == tree_id) {
        return Err("git_empty");
    }
    idx.write().map_err(git_err)?;
    let id = repo
        .commit(
            Some("HEAD"),
            &signature,
            &signature,
            message,
            &tree,
            &parent.iter().collect::<Vec<_>>(),
        )
        .map_err(git_err)?
        .to_string();
    if args["name"].is_string() && args["email"].is_string() {
        if let Ok(mut cfg) = identity_config(repo) {
            let _ = cfg.set_str("user.name", &name);
            let _ = cfg.set_str("user.email", &email);
        }
    }
    Ok(json!({"id":id,"idShort":&id[..7]}))
}

fn patch(repo: &Repository, path: Option<&str>, against: &str) -> Result<Value> {
    let mut opts = DiffOptions::new();
    opts.ignore_submodules(true)
        .disable_pathspec_match(true)
        .include_untracked(true)
        .show_untracked_content(true)
        .recurse_untracked_dirs(true)
        .max_size(MAX_NOTE as i64);
    if let Some(p) = path {
        if !eligible(p) {
            return Err("escape");
        }
        opts.pathspec(p);
    }
    let diff = if against == "HEAD" {
        let head = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        repo.diff_tree_to_workdir_with_index(head.as_ref(), Some(&mut opts))
            .map_err(git_err)?
    } else {
        let c = repo
            .find_commit(Oid::from_str(against).map_err(git_err)?)
            .map_err(git_err)?;
        let tree = c.tree().map_err(git_err)?;
        let parent = if c.parent_count() > 0 {
            Some(c.parent(0).and_then(|p| p.tree()).map_err(git_err)?)
        } else {
            None
        };
        repo.diff_tree_to_tree(parent.as_ref(), Some(&tree), Some(&mut opts))
            .map_err(git_err)?
    };
    if path.is_none() {
        let mut files = Vec::new();
        for d in diff.deltas().take(1000) {
            let kind = match d.status() {
                git2::Delta::Added => "A",
                git2::Delta::Deleted => "D",
                git2::Delta::Renamed => "R",
                git2::Delta::Typechange => "T",
                _ => "M",
            };
            if let Some(path) = d
                .new_file()
                .path()
                .and_then(Path::to_str)
                .filter(|p| eligible(p))
            {
                files.push(json!({"path":path,"kind":kind}));
            }
        }
        return Ok(Value::Array(files));
    }
    let mut output = String::new();
    let mut overflow = false;
    let result = diff.print(git2::DiffFormat::Patch, |_, _, line| {
        if output.len() + line.content().len() > MAX_NOTE {
            overflow = true;
            return false;
        }
        if matches!(line.origin(), '+' | '-' | ' ') {
            output.push(line.origin());
        }
        output.push_str(&String::from_utf8_lossy(line.content()));
        true
    });
    if overflow {
        return Err("too_large");
    }
    result.map_err(git_err)?;
    Ok(Value::String(output))
}

fn valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('\0')
        && git2::Branch::name_is_valid(name).unwrap_or(false)
        && !name.starts_with('-')
        && name.len() <= 200
        && !name
            .chars()
            .any(|c| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn clean(repo: &Repository) -> Result<()> {
    if repo.state() != RepositoryState::Clean || !changes(repo)?.is_empty() {
        return Err("git_dirty");
    }
    Ok(())
}

// Reject trees that introduce links, hidden state or files the vault cannot manage.
fn check_diff(repo: &Repository, head: &git2::Tree<'_>, target: &git2::Tree<'_>) -> Result<()> {
    let diff = repo
        .diff_tree_to_tree(Some(head), Some(target), None)
        .map_err(git_err)?;
    let mut bytes = 0usize;
    if diff.deltas().len() > 5000 {
        return Err("too_large");
    }
    for delta in diff.deltas() {
        for f in [delta.old_file(), delta.new_file()] {
            if !f.exists() {
                continue;
            }
            if !matches!(
                f.mode(),
                git2::FileMode::Blob | git2::FileMode::BlobExecutable
            ) || !f.path().and_then(Path::to_str).is_some_and(eligible)
            {
                return Err("git_layout");
            }
        }
        let file = delta.new_file();
        if file.exists() {
            let path = file.path().and_then(Path::to_str).ok_or("encoding")?;
            let image = files::image_mime(path).is_some();
            let limit = if image { files::MAX_IMAGE } else { MAX_NOTE };
            let (size, kind) = repo
                .odb()
                .and_then(|db| db.read_header(file.id()))
                .map_err(git_err)?;
            if kind != git2::ObjectType::Blob {
                return Err("git_layout");
            }
            bytes = bytes.saturating_add(size);
            if size > limit || bytes > 128 * 1024 * 1024 {
                return Err("too_large");
            }
            if !image {
                let blob = repo.find_blob(file.id()).map_err(git_err)?;
                std::str::from_utf8(blob.content()).map_err(|_| "encoding")?;
            }
        }
    }
    Ok(())
}

fn checkout(repo: &Repository, args: &Value) -> Result<Value> {
    let name = string(args, "refName")?;
    if args["remote"] == true {
        return remote::checkout_remote(repo, name);
    }
    clean(repo)?;
    let branch = if valid_branch(name) {
        repo.find_branch(name, BranchType::Local).ok()
    } else {
        None
    };
    let target = match &branch {
        Some(b) => b.get().peel_to_commit().map_err(git_err)?,
        None if name.len() == 40 => repo
            .find_commit(Oid::from_str(name).map_err(git_err)?)
            .map_err(git_err)?,
        _ => return Err("git_no_head"),
    };
    let from = repo
        .head()
        .and_then(|h| h.peel_to_tree())
        .map_err(git_err)?;
    check_diff(repo, &from, &target.tree().map_err(git_err)?)?;
    repo.checkout_tree(
        target.as_object(),
        Some(
            git2::build::CheckoutBuilder::new()
                .safe()
                .overwrite_ignored(false),
        ),
    )
    .map_err(git_err)?;
    match branch {
        Some(b) => repo.set_head(b.get().name().ok_or("encoding")?),
        None => repo.set_head_detached(target.id()),
    }
    .map_err(git_err)?;
    Ok(Value::Null)
}

fn revert(repo: &Repository, args: &Value) -> Result<Value> {
    clean(repo)?;
    let (name, email) = author(repo, &Value::Null)?;
    let sig = git2::Signature::now(&name, &email).map_err(git_err)?;
    let id = Oid::from_str(string(args, "hash")?).map_err(git_err)?;
    let undo = repo.find_commit(id).map_err(git_err)?;
    let head = repo
        .head()
        .and_then(|h| h.peel_to_commit())
        .map_err(git_err)?;
    if undo.parent_count() > 1 {
        return Err("git_layout");
    }
    let mut idx = repo.revert_commit(&undo, &head, 0, None).map_err(git_err)?;
    if idx.has_conflicts() {
        return Err("git_dirty");
    }
    let tree = repo
        .find_tree(idx.write_tree_to(repo).map_err(git_err)?)
        .map_err(git_err)?;
    if tree.id() == head.tree_id() {
        return Err("git_empty");
    }
    check_diff(repo, &head.tree().map_err(git_err)?, &tree)?;
    let message = format!(
        "Revert \"{}\"\n\nThis reverts commit {id}.",
        undo.summary().unwrap_or_default()
    );
    repo.checkout_tree(
        tree.as_object(),
        Some(
            git2::build::CheckoutBuilder::new()
                .safe()
                .overwrite_ignored(false),
        ),
    )
    .map_err(git_err)?;
    repo.commit(Some("HEAD"), &sig, &sig, &message, &tree, &[&head])
        .map_err(git_err)?;
    Ok(Value::Null)
}

impl Vault {
    fn open_git(&self, home: &Path, create: bool) -> Result<Option<Repository>> {
        let scratch = home.join("scratch");
        let path = self.location.as_deref().unwrap_or(&scratch);
        same_dir(&self.root, path)?;
        let exists = match self.root.symlink_metadata(".git") {
            Ok(meta) if meta.is_dir() => true,
            Ok(_) => return Err("git_layout"),
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(io_error(e)),
        };
        if !exists && !create {
            return Ok(None);
        }
        check_tree(&self.root, "", 0, &mut 0)?;
        #[cfg(target_env = "ohos")]
        picker_git_config(home, path, &self.root)?;
        if !exists {
            let mut options = git2::RepositoryInitOptions::new();
            options
                .no_reinit(true)
                .external_template(false)
                .initial_head("main");
            let new_repo = Repository::init_opts(path, &options).map_err(git_err)?;
            // Preserve LF, CRLF and BOM bytes for the conditional save protocol.
            identity_config(&new_repo)?
                .set_bool("core.autocrlf", false)
                .map_err(git_err)?;
        }
        let meta = self.root.open_dir_nofollow(".git").map_err(io_error)?;
        validate_config(&meta)?;
        let repo = Repository::open_ext(
            path,
            git2::RepositoryOpenFlags::NO_SEARCH,
            Vec::<&std::ffi::OsStr>::new(),
        )
        .map_err(git_err)?;
        same_dir(&meta, repo.path())?;
        same_dir(&self.root, repo.workdir().ok_or("git_layout")?)?;
        repo.add_ignore_rule(".trash/\n.notelume-*.tmp\n.notelume-backup/\n.notelume-ai/\n")
            .map_err(git_err)?;
        // An empty vault may be about to receive an existing repository.
        // Don't introduce an untracked file that collides with its first tree.
        // The in-memory rules above protect private files in either case.
        if !exists && !self.root.exists(".gitignore") && !changes(&repo)?.is_empty() {
            Stage::prepare(&self.root, INITIAL_IGNORE)?.commit(".gitignore", true)?;
        }
        Ok(Some(repo))
    }

    pub fn git(&self, home: &Path, action: &str, args: Value) -> Result<Value> {
        let Some(repo) = self.open_git(home, action == "git_init")? else {
            return match action {
                "git_open" => Ok(json!({"isRepo":false,"hasHead":false})),
                "git_config_identity" => Ok(Value::Null),
                _ => Err("git_no_head"),
            };
        };
        match action {
            "git_open" | "git_init" => Ok(info(&repo)),
            "git_status" => Ok(Value::Array(
                changes(&repo)?.iter().take(1000).map(describe).collect(),
            )),
            "git_log" => history(&repo, args["limit"].as_u64().unwrap_or(200) as usize),
            "git_config_identity" => Ok(match author(&repo, &Value::Null) {
                Ok((name, email)) => json!({"name":name,"email":email}),
                _ => Value::Null,
            }),
            "git_commit_all" => commit(&repo, &args),
            "git_diff_file" => patch(
                &repo,
                Some(string(&args, "path")?),
                string(&args, "against")?,
            ),
            "git_r_commit_files" => patch(&repo, None, string(&args, "hash")?),
            "git_r_merge_state" => Ok(json!(repo.state() == RepositoryState::Merge)),
            "git_r_remote_list" => remote::list(&repo),
            "git_r_remote_add" | "git_r_remote_set_url" => {
                remote::configure(&repo, &args, action == "git_r_remote_add")
            }
            "git_r_upstream" | "git_r_ahead_behind" => {
                remote::tracking(&repo, action == "git_r_upstream")
            }
            "git_r_plan" => remote::describe_plan(&repo, &args),
            "git_r_conflict_text" => remote::conflict_text(&repo, &args),
            "git_r_finish" => remote::resolve_merge(&repo, &args),
            "git_r_branch_list" => {
                let mut out = Vec::new();
                for b in repo.branches(None).map_err(git_err)?.take(1000) {
                    let (branch, kind) = b.map_err(git_err)?;
                    let name = branch.name().map_err(git_err)?.ok_or("encoding")?;
                    if valid_branch(name) && branch.get().symbolic_target().is_none() {
                        out.push(json!({"name":name,"remote":kind == BranchType::Remote,"current":branch.is_head()}));
                    }
                }
                Ok(Value::Array(out))
            }
            "git_r_branch_create" => {
                let name = string(&args, "name")?;
                if !valid_branch(name) {
                    return Err("git_branch");
                }
                let head = repo
                    .head()
                    .and_then(|h| h.peel_to_commit())
                    .map_err(git_err)?;
                let branch = repo.branch(name, &head, false).map_err(git_err)?;
                repo.set_head(branch.get().name().ok_or("encoding")?)
                    .map_err(git_err)?;
                Ok(Value::Null)
            }
            "git_r_checkout" => checkout(&repo, &args),
            "git_r_revert" => revert(&repo, &args),
            "git_discard" => self.discard(&repo, string(&args, "path")?),
            _ => Err("unavailable"),
        }
    }

    fn discard(&self, repo: &Repository, path: &str) -> Result<Value> {
        if !eligible(path) || path == ".gitignore" {
            return Err("git_layout");
        }
        if repo.state() != RepositoryState::Clean {
            return Err("git_dirty");
        }
        let mut idx = repo.index().map_err(git_err)?;
        let head = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        let (dir, leaf) = self.location(path, true)?;
        let entry = head
            .as_ref()
            .and_then(|tree| tree.get_path(Path::new(path)).ok());
        let before = match read_limited(&dir, leaf, 24 * 1024 * 1024) {
            Ok(data) => Some(data),
            Err("not_found") => None,
            Err(e) => return Err(e),
        };
        if let Some(entry) = entry {
            if !matches!(entry.filemode(), 0o100644 | 0o100755) {
                return Err("git_layout");
            }
            let blob = repo.find_blob(entry.id()).map_err(git_err)?;
            if blob.size() > 24 * 1024 * 1024 {
                return Err("too_large");
            }
            let stage = Stage::prepare(&dir, blob.content())?;
            if let Some(original) = &before {
                if read_limited(&dir, leaf, 24 * 1024 * 1024)? != *original {
                    return Err("conflict");
                }
            }
            stage.commit(leaf, before.is_none())?;
            idx.add_path(Path::new(path)).map_err(git_err)?;
        } else {
            if before.is_some() {
                let trash = match self.root.create_dir(".trash") {
                    Ok(()) => self.root.open_dir_nofollow(".trash").map_err(io_error)?,
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                        self.root.open_dir_nofollow(".trash").map_err(io_error)?
                    }
                    Err(e) => return Err(io_error(e)),
                };
                let id = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| "io")?
                    .as_nanos();
                let sub = format!("git-{id}");
                trash.create_dir(&sub).map_err(io_error)?;
                dir.rename(leaf, &trash.open_dir_nofollow(sub).map_err(io_error)?, leaf)
                    .map_err(io_error)?;
            }
            if idx.get_path(Path::new(path), 0).is_some() {
                idx.remove_path(Path::new(path)).map_err(git_err)?;
            }
        }
        idx.write().map_err(git_err)?;
        Ok(Value::Null)
    }
}
