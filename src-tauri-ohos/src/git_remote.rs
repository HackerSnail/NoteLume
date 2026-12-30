//! Remote Git operations run only after the UI has reviewed the exact
//! repository, branch, current commit, direction and destination. Refresh and
//! history queries never contact a remote. All credentials are per operation.
use super::*;
use git2::{AutotagOption, FetchOptions, PushOptions, RemoteCallbacks};
use std::collections::{HashMap, HashSet};
use url::Url;

#[derive(Clone, PartialEq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub action: String,
    pub url: String,
    name: String,
    branch: String,
    target: String,
    head: Option<String>,
    set_upstream: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Credentials {
    pub username: String,
    pub token: String,
}

impl Credentials {
    pub fn check(&self, plan: &Plan) -> Result<()> {
        if self.username.is_empty() && self.token.is_empty() {
            return Ok(());
        }
        if !plan.url.starts_with("https://")
            || self.username.is_empty()
            || self.token.is_empty()
            || self.username.len() > 256
            || self.token.len() > 4096
            || self.username.contains(':')
            || self
                .username
                .chars()
                .chain(self.token.chars())
                .any(char::is_control)
        {
            return Err("git_auth");
        }
        Ok(())
    }
}

fn validate_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 100
        || name.starts_with(['.', '-'])
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        || !git2::Remote::is_valid_name(name)
    {
        return Err("git_remote");
    }
    Ok(())
}

// No git://, scp notation, URL credentials, fragments, local files or URL
// rewrites. Plain HTTP is only available for an explicitly chosen anonymous
// loopback service with a port. It is not a fallback for a TLS failure.
fn endpoint(raw: &str) -> Result<String> {
    let raw = raw.trim_end_matches('/');
    if raw.len() > 1024
        || !raw.is_ascii()
        || raw.contains(['\\', '@', '?', '#', '%'])
        || raw.bytes().any(|b| b.is_ascii_control() || b == b' ')
        || raw.split('/').any(|c| matches!(c, "." | ".."))
    {
        return Err("git_url");
    }
    let value = Url::parse(raw).map_err(|_| "git_url")?;
    let local = value.scheme() == "http"
        && value.host_str() == Some("127.0.0.1")
        && value.port().is_some_and(|p| p >= 1024);
    if !(value.scheme() == "https" || local)
        || value.host_str().is_none()
        || !value.username().is_empty()
        || value.password().is_some()
        || value.as_str() != raw
        || value.path().len() < 2
        || value.path().contains("//")
        || !value
            .path()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-.~+".contains(&b))
    {
        return Err("git_url");
    }
    Ok(raw.to_owned())
}

fn config_string(config: &git2::Config, key: &str) -> Result<Option<String>> {
    match config.get_string(key) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(None),
        Err(_) => Err("git_layout"),
    }
}

fn remote_url(repo: &Repository, name: &str) -> Result<String> {
    validate_name(name)?;
    let cfg = identity_config(repo)?;
    let url = config_string(&cfg, &format!("remote.{name}.url"))?.ok_or("git_remote")?;
    endpoint(&url)
}

fn names(repo: &Repository) -> Result<Vec<String>> {
    let names = repo.remotes().map_err(git_err)?;
    if names.len() > 128 {
        return Err("too_large");
    }
    names
        .iter()
        .map(|raw| {
            let name = raw.ok_or("git_remote")?;
            validate_name(name)?;
            Ok(name.to_owned())
        })
        .collect()
}

pub(super) fn list(repo: &Repository) -> Result<Value> {
    Ok(Value::Array(names(repo)?.into_iter().map(|name| {
        // Inherited URLs can embed secrets. Never display a rejected URL.
        let url = remote_url(repo, &name).ok();
        json!({"name":name, "url":url.as_deref().unwrap_or(""), "unsupported":url.is_none()})
    }).collect()))
}

pub(super) fn configure(repo: &Repository, args: &Value, add: bool) -> Result<Value> {
    let name = string(args, "name")?;
    validate_name(name)?;
    let url = endpoint(string(args, "url")?.trim())?;
    if add {
        repo.remote(name, &url).map_err(git_err)?;
    } else {
        if !names(repo)?.iter().any(|n| n == name) {
            return Err("git_remote");
        }
        repo.remote_set_url(name, &url).map_err(git_err)?;
    }
    if remote_url(repo, name)? != url {
        return Err("git_layout");
    }
    Ok(Value::Null)
}

fn current(repo: &Repository) -> Result<(String, Option<String>)> {
    let head = repo.find_reference("HEAD").map_err(git_err)?;
    let name = head
        .symbolic_target()
        .and_then(|s| s.strip_prefix("refs/heads/"))
        .filter(|s| valid_branch(s))
        .ok_or("git_branch")?;
    let oid = match repo.find_reference(&format!("refs/heads/{name}")) {
        Ok(r) => Some(r.target().ok_or("git_layout")?.to_string()),
        Err(e) if e.code() == ErrorCode::NotFound => None,
        Err(e) => return Err(git_err(e)),
    };
    Ok((name.into(), oid))
}

fn upstream(repo: &Repository, branch: &str) -> Result<Option<(String, String)>> {
    let cfg = identity_config(repo)?;
    let remote = config_string(&cfg, &format!("branch.{branch}.remote"))?;
    let target = config_string(&cfg, &format!("branch.{branch}.merge"))?;
    match (remote, target) {
        (None, None) => Ok(None),
        (Some(name), Some(full)) => {
            validate_name(&name)?;
            let branch = full
                .strip_prefix("refs/heads/")
                .filter(|s| valid_branch(s))
                .ok_or("git_branch")?;
            Ok(Some((name, branch.into())))
        }
        _ => Err("git_layout"),
    }
}

fn track(repo: &Repository, plan: &Plan) -> Result<()> {
    if !plan.set_upstream {
        return Ok(());
    }
    set_tracking(repo, &plan.branch, &plan.name, &plan.target)
}

fn set_tracking(repo: &Repository, local: &str, name: &str, target: &str) -> Result<()> {
    let tracking = format!("{name}/{target}");
    // libgit2 resolves short branch names locally first. Refuse ambiguity.
    if repo.find_branch(&tracking, BranchType::Local).is_ok() {
        return Err("git_branch");
    }
    repo.find_branch(local, BranchType::Local)
        .and_then(|mut branch| branch.set_upstream(Some(&tracking)))
        .map_err(git_err)?;
    if upstream(repo, local)? != Some((name.into(), target.into())) {
        return Err("git_layout");
    }
    Ok(())
}

pub(super) fn tracking(repo: &Repository, name_only: bool) -> Result<Value> {
    let Ok((branch, Some(local))) = current(repo) else {
        return Ok(Value::Null);
    };
    let Some((name, target)) = upstream(repo, &branch)? else {
        return Ok(Value::Null);
    };
    let upstream = format!("{name}/{target}");
    if name_only {
        return Ok(json!(upstream));
    }
    let Ok(id) = repo.refname_to_id(&format!("refs/remotes/{upstream}")) else {
        return Ok(Value::Null);
    };
    let (ahead, behind) = repo
        .graph_ahead_behind(Oid::from_str(&local).map_err(git_err)?, id)
        .map_err(git_err)?;
    Ok(json!({"ahead":ahead,"behind":behind,"upstream":upstream}))
}

impl Plan {
    fn prepare(repo: &Repository, action: &str, preferred: Option<&str>) -> Result<Self> {
        if !matches!(action, "fetch" | "pull" | "merge" | "push") {
            return Err("operation");
        }
        let (branch, head) = current(repo)?;
        if action == "push" && head.is_none() {
            return Err("git_no_head");
        }
        if action == "pull" || action == "merge" {
            clean_for_update(repo, head.is_none())?;
        }
        let upstream = upstream(repo, &branch)?;
        let choices = names(repo)?;
        let default = || {
            choices
                .iter()
                .find(|s| *s == "origin")
                .or(choices.first())
                .map(String::as_str)
                .ok_or("git_remote")
        };
        let (name, target) = if action == "fetch" {
            (
                preferred.map_or_else(default, Ok)?.to_owned(),
                branch.clone(),
            )
        } else if let Some(pair) = &upstream {
            pair.clone()
        } else {
            (default()?.to_owned(), branch.clone())
        };
        let mut url = remote_url(repo, &name)?;
        if action == "push" {
            let cfg = identity_config(repo)?;
            if let Some(raw) = config_string(&cfg, &format!("remote.{name}.pushurl"))? {
                url = endpoint(&raw)?;
            }
            // An explicit push target other than the branch's remote must not
            // be silently ignored or inferred.
            for key in [
                format!("branch.{branch}.pushremote"),
                "remote.pushdefault".into(),
            ] {
                if config_string(&cfg, &key)?.is_some_and(|n| n != name) {
                    return Err("git_layout");
                }
            }
        }
        Ok(Self {
            action: action.into(),
            url,
            name,
            branch,
            target,
            head,
            set_upstream: action != "fetch" && upstream.is_none(),
        })
    }

    fn verify(&self, repo: &Repository) -> Result<()> {
        let fresh = Self::prepare(repo, &self.action, Some(&self.name))?;
        if *self != fresh {
            return Err("git_changed");
        }
        Ok(())
    }

    fn local_ref(&self) -> String {
        format!("refs/heads/{}", self.branch)
    }
    fn target_ref(&self) -> String {
        format!("refs/heads/{}", self.target)
    }
    fn tracking_ref(&self) -> String {
        format!("refs/remotes/{}/{}", self.name, self.target)
    }
    fn local(&self) -> Result<Oid> {
        Oid::from_str(self.head.as_deref().ok_or("git_no_head")?).map_err(git_err)
    }
}

pub(super) fn describe_plan(repo: &Repository, args: &Value) -> Result<Value> {
    let plan = Plan::prepare(repo, string(args, "operation")?, args["remote"].as_str())?;
    Ok(json!(plan))
}

fn store_remote(repo: &Repository, full: &str, id: Oid) -> Result<()> {
    if !git2::Reference::is_valid_name(full) {
        return Err("git_branch");
    }
    let previous = match repo.find_reference(full) {
        Ok(r) => Some(r.target().ok_or("git_layout")?),
        Err(e) if e.code() == ErrorCode::NotFound => None,
        Err(e) => return Err(git_err(e)),
    };
    match previous {
        Some(old) if old == id => return Ok(()),
        Some(old) => repo.reference_matching(full, id, true, old, "NoteLume: remote update"),
        None => repo.reference(full, id, false, "NoteLume: remote update"),
    }
    .map_err(git_err)?;
    Ok(())
}

fn fetch(repo: &Repository, plan: &Plan, send: transport::Rpc) -> Result<Vec<(String, Oid)>> {
    let all = plan.action == "fetch";
    transport::run(repo, false, send, |remote| {
        let mut options = FetchOptions::new();
        let mut callbacks = RemoteCallbacks::new();
        callbacks.transfer_progress(|progress| {
            progress.total_objects() <= 100_000 && progress.received_bytes() <= transport::LIMIT
        });
        options
            .remote_callbacks(callbacks)
            .download_tags(AutotagOption::None)
            .update_fetchhead(false);
        let spec = if all {
            format!("+refs/heads/*:refs/remotes/{}/*", plan.name)
        } else {
            format!("+{}:{}", plan.target_ref(), plan.tracking_ref())
        };
        remote
            .download(&[spec], Some(&mut options))
            .map_err(|error| {
                if error.code() == ErrorCode::NotFound {
                    "git_remote_branch"
                } else {
                    "git_protocol"
                }
            })?;
        let mut refs = Vec::new();
        let mut seen = HashSet::new();
        for head in remote.list().map_err(git_err)? {
            let Some(name) = head.name().strip_prefix("refs/heads/") else {
                continue;
            };
            if !all && name != plan.target {
                continue;
            }
            if !valid_branch(name) || name == "HEAD" || !seen.insert(name.to_owned()) {
                return Err("git_branch");
            }
            if refs.len() >= 1000 {
                return Err("too_large");
            }
            let oid = head.oid();
            repo.find_commit(oid).map_err(|_| "git_protocol")?;
            refs.push((name.to_owned(), oid));
        }
        remote.disconnect().map_err(git_err)?;
        Ok(refs)
    })
}

fn push(repo: &Repository, plan: &Plan, send: transport::Rpc) -> Result<()> {
    let id = plan.local()?;
    let src = plan.local_ref();
    let dst = plan.target_ref();
    transport::run(repo, true, send, |remote| {
        let mut rejected = false;
        let mut reported = false;
        let mut current = false;
        let mut negotiated = false;
        let result = {
            let mut callbacks = RemoteCallbacks::new();
            callbacks.push_negotiation(|updates| {
                if updates.len() == 1
                    && updates[0].src_refname() == Some(src.as_str())
                    && updates[0].dst_refname() == Some(dst.as_str())
                    && updates[0].dst() == id
                {
                    current = updates[0].src() == id;
                    negotiated = true;
                    Ok(())
                } else {
                    Err(git2::Error::from_str("branch changed"))
                }
            });
            callbacks.push_update_reference(|name, reason| {
                if name != dst || reported {
                    return Err(git2::Error::from_str("unexpected push report"));
                }
                rejected = reason.is_some();
                reported = true;
                Ok(())
            });
            let mut options = PushOptions::new();
            options
                .remote_callbacks(callbacks)
                .packbuilder_parallelism(1);
            remote.push(&[format!("{src}:{dst}")], Some(&mut options))
        };
        if rejected {
            return Err("git_rejected");
        }
        result.map_err(|error| match error.code() {
            ErrorCode::NotFastForward => "git_non_ff",
            _ if negotiated => "git_check_push",
            _ => "git_protocol",
        })?;
        // A successful unpack alone does not acknowledge the target branch.
        // Never advance its tracking ref on an absent or incomplete report.
        if !reported && !current {
            return Err("git_check_push");
        }
        Ok(())
    })
}

fn clean_for_update(repo: &Repository, unborn: bool) -> Result<()> {
    if !unborn {
        return clean(repo);
    }
    // The only untracked file allowed for the first pull is the exact
    // .gitignore written by git_init. A user's own ignore list is preserved.
    if repo.state() != RepositoryState::Clean {
        return Err("git_dirty");
    }
    for (path, status) in changes(repo)? {
        if path != ".gitignore" || status != Status::WT_NEW {
            return Err("git_dirty");
        }
        let root = Dir::open_ambient_dir(
            repo.workdir().ok_or("git_layout")?,
            cap_std::ambient_authority(),
        )
        .map_err(io_error)?;
        if read_limited(&root, ".gitignore", INITIAL_IGNORE.len()).map_err(|err| {
            if err == "too_large" {
                "git_dirty"
            } else {
                err
            }
        })? != INITIAL_IGNORE
        {
            return Err("git_dirty");
        }
    }
    Ok(())
}

fn base_tree<'a>(repo: &'a Repository, id: Option<&str>) -> Result<git2::Tree<'a>> {
    if let Some(id) = id {
        return repo
            .find_commit(Oid::from_str(id).map_err(git_err)?)
            .and_then(|c| c.tree())
            .map_err(git_err);
    }
    let empty = repo
        .treebuilder(None)
        .and_then(|b| b.write())
        .map_err(git_err)?;
    repo.find_tree(empty).map_err(git_err)
}

fn safe_update(repo: &Repository, previous: Option<&str>, tree: &git2::Tree<'_>) -> Result<()> {
    let base = base_tree(repo, previous)?;
    check_diff(repo, &base, tree)?;
    clean_for_update(repo, previous.is_none())?;
    let mut options = git2::build::CheckoutBuilder::new();
    options.safe().overwrite_ignored(false);
    if previous.is_none()
        && repo
            .workdir()
            .ok_or("git_layout")?
            .join(".gitignore")
            .exists()
    {
        if let Some(entry) = tree.get_name(".gitignore") {
            let root = Dir::open_ambient_dir(
                repo.workdir().ok_or("git_layout")?,
                cap_std::ambient_authority(),
            )
            .map_err(io_error)?;
            if repo.find_blob(entry.id()).map_err(git_err)?.content() != INITIAL_IGNORE
                || read_limited(&root, ".gitignore", 1024 * 1024)? != INITIAL_IGNORE
            {
                return Err("git_dirty");
            }
            // A safe initial checkout treats even identical untracked files
            // as a collision. Check out only the other paths, then index the
            // identical existing entry without replacing the file on disk.
            let mut builder = repo.treebuilder(Some(tree)).map_err(git_err)?;
            builder.remove(".gitignore").map_err(git_err)?;
            let rest = repo
                .find_tree(builder.write().map_err(git_err)?)
                .map_err(git_err)?;
            repo.checkout_tree(rest.as_object(), Some(&mut options))
                .map_err(git_err)?;
            let mut index = repo.index().map_err(git_err)?;
            index.read_tree(tree).map_err(git_err)?;
            return index.write().map_err(|_| "uncertain");
        }
    }
    repo.checkout_tree(tree.as_object(), Some(&mut options))
        .map_err(git_err)
}

pub(super) fn checkout_remote(repo: &Repository, name: &str) -> Result<Value> {
    let (remote, short) = name.split_once('/').ok_or("git_branch")?;
    validate_name(remote)?;
    if !valid_branch(short) || !valid_branch(name) || short == "HEAD" {
        return Err("git_branch");
    }
    let full = format!("refs/remotes/{name}");
    let id = repo
        .find_reference(&full)
        .map_err(git_err)?
        .target()
        .ok_or("git_branch")?;
    let target = repo.find_commit(id).map_err(git_err)?;
    match repo.find_branch(short, BranchType::Local) {
        Ok(_) => {
            if upstream(repo, short)? != Some((remote.into(), short.into())) {
                return Err("exists");
            }
            return checkout(repo, &json!({"refName": short}));
        }
        Err(e) if e.code() == ErrorCode::NotFound => (),
        Err(e) => return Err(git_err(e)),
    }
    let before = match repo.head() {
        Ok(head) => Some(head.peel_to_commit().map_err(git_err)?.id().to_string()),
        Err(e) if e.code() == ErrorCode::UnbornBranch => None,
        Err(e) => return Err(git_err(e)),
    };
    let local = format!("refs/heads/{short}");
    let mut tx = repo.transaction().map_err(git_err)?;
    for r in ["HEAD", &local, &full] {
        tx.lock_ref(r).map_err(git_err)?;
    }
    if repo.find_reference(&local).is_ok() || repo.refname_to_id(&full).map_err(git_err)? != id {
        return Err("git_changed");
    }
    tx.set_target(&local, id, None, "NoteLume: track remote")
        .map_err(git_err)?;
    tx.set_symbolic_target("HEAD", &local, None, "NoteLume: checkout remote")
        .map_err(git_err)?;
    safe_update(repo, before.as_deref(), &target.tree().map_err(git_err)?)?;
    tx.commit().map_err(|_| "uncertain")?;
    set_tracking(repo, short, remote, short).map_err(|_| "git_check_tracking")?;
    Ok(Value::Null)
}

fn preview(repo: &Repository, entry: Option<&git2::IndexEntry>) -> Result<Value> {
    let Some(entry) = entry else {
        return Ok(Value::Null);
    };
    let blob = repo.find_blob(entry.id).map_err(git_err)?;
    let text = if !blob.is_binary() {
        std::str::from_utf8(blob.content())
            .ok()
            .map(|s| s.chars().take(2048).collect::<String>())
    } else {
        None
    };
    Ok(
        json!({"size":blob.size(), "truncated":text.as_ref().is_some_and(|s| s.len() < blob.size()),
        "id":entry.id.to_string(), "text":text}),
    )
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Choice {
    Side(String),
    Edit { text: String },
}

#[derive(Deserialize)]
struct Resolution {
    choices: HashMap<String, Choice>,
    message: Option<String>,
}

fn merge_index(
    repo: &Repository,
    ours: &git2::Commit<'_>,
    theirs: &git2::Commit<'_>,
) -> Result<git2::Index> {
    repo.merge_base(ours.id(), theirs.id())
        .map_err(|_| "git_unrelated")?;
    check_diff(
        repo,
        &ours.tree().map_err(git_err)?,
        &theirs.tree().map_err(git_err)?,
    )?;
    let mut opts = git2::MergeOptions::new();
    opts.find_renames(false);
    repo.merge_commits(ours, theirs, Some(&opts))
        .map_err(git_err)
}

fn verify_tip(repo: &Repository, plan: &Plan, tip: Oid) -> Result<()> {
    plan.verify(repo)?;
    if repo
        .find_reference(&plan.tracking_ref())
        .map_err(git_err)?
        .target()
        != Some(tip)
    {
        return Err("git_changed");
    }
    Ok(())
}

fn editable_blob<'a>(repo: &'a Repository, entry: &git2::IndexEntry) -> Result<git2::Blob<'a>> {
    if !matches!(entry.mode, 0o100644 | 0o100755) {
        return Err("git_layout");
    }
    let (size, kind) = repo
        .odb()
        .and_then(|db| db.read_header(entry.id))
        .map_err(git_err)?;
    if kind != git2::ObjectType::Blob || size > MAX_NOTE {
        return Err("too_large");
    }
    let blob = repo.find_blob(entry.id).map_err(git_err)?;
    if blob.is_binary()
        || blob.content().contains(&0)
        || std::str::from_utf8(blob.content()).is_err()
    {
        return Err("encoding");
    }
    Ok(blob)
}

// Only the verified conflict is addressable. The short preview is never an
// editing baseline and this read cannot accept a blob ID or update the tree.
pub(super) fn conflict_text(repo: &Repository, args: &Value) -> Result<Value> {
    let (plan, tip) = review_target(args)?;
    let path = string(args, "path")?;
    if !eligible(path) || !is_markdown(path) {
        return Err("git_layout");
    }
    verify_tip(repo, &plan, tip)?;
    let ours = repo.find_commit(plan.local()?).map_err(git_err)?;
    let theirs = repo.find_commit(tip).map_err(git_err)?;
    let idx = merge_index(repo, &ours, &theirs)?;
    let mut versions = json!({});
    for (stage, side) in [(2, "ours"), (3, "theirs")] {
        let text = match idx.get_path(Path::new(path), stage) {
            Some(entry) if entry.path == path.as_bytes() => {
                let blob = editable_blob(repo, &entry)?;
                Value::String(
                    std::str::from_utf8(blob.content())
                        .map_err(|_| "encoding")?
                        .to_owned(),
                )
            }
            Some(_) => return Err("git_changed"),
            None => Value::Null,
        };
        versions[side] = text;
    }
    if versions["ours"].is_null() && versions["theirs"].is_null() {
        return Err("git_changed");
    }
    Ok(versions)
}

// Merge into a disposable index. No conflict marker, partial choice or
// MERGE_HEAD is ever written to an open note while the user is deciding.
fn conflict_choices(
    repo: &Repository,
    idx: &mut git2::Index,
    choices: Option<&HashMap<String, Choice>>,
) -> Result<Vec<Value>> {
    let conflicts = idx
        .conflicts()
        .map_err(git_err)?
        .take(65)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(git_err)?;
    if conflicts.len() > 64 {
        return Err("too_large");
    }
    if choices.is_some_and(|map| map.len() != conflicts.len()) {
        return Err("git_changed");
    }
    let mut report = Vec::new();
    for conflict in conflicts {
        let sides = [&conflict.ancestor, &conflict.our, &conflict.their];
        let first = sides.iter().find_map(|e| e.as_ref()).ok_or("git_layout")?;
        let path = std::str::from_utf8(&first.path)
            .map_err(|_| "encoding")?
            .to_owned();
        if !eligible(&path)
            || sides
                .iter()
                .filter_map(|e| e.as_ref())
                .any(|entry| entry.path != first.path || !matches!(entry.mode, 0o100644 | 0o100755))
        {
            return Err("git_layout");
        }
        if let Some(choices) = choices {
            for (i, entry) in sides.iter().enumerate() {
                if entry.is_some() {
                    idx.remove(Path::new(&path), (i + 1) as i32)
                        .map_err(git_err)?;
                }
            }
            let selected = match choices.get(&path) {
                Some(Choice::Side(side)) if side == "ours" => conflict.our,
                Some(Choice::Side(side)) if side == "theirs" => conflict.their,
                Some(Choice::Edit { text }) => {
                    if !is_markdown(&path) || text.contains('\0') || text.trim().is_empty() {
                        return Err("operation");
                    }
                    for entry in [conflict.our.as_ref(), conflict.their.as_ref()]
                        .into_iter()
                        .flatten()
                    {
                        editable_blob(repo, entry)?;
                    }
                    let mut entry = conflict.our.or(conflict.their).ok_or("git_changed")?;
                    entry.id = repo.blob(text.as_bytes()).map_err(git_err)?;
                    entry.file_size = text.len() as u32;
                    Some(entry)
                }
                _ => return Err("git_changed"),
            };
            if let Some(mut entry) = selected {
                entry.flags &= !0x3000; // resolve to stage zero
                idx.add(&entry).map_err(git_err)?;
            }
        } else {
            report.push(
                json!({"path":path, "ours":preview(repo,conflict.our.as_ref())?,
                "theirs":preview(repo,conflict.their.as_ref())?}),
            );
        }
    }
    Ok(report)
}

fn integrate(
    repo: &Repository,
    plan: &Plan,
    tip: Oid,
    resolution: Option<&Resolution>,
) -> Result<Value> {
    let choices = resolution.map(|r| &r.choices);
    verify_tip(repo, plan, tip)?;
    let theirs = repo.find_commit(tip).map_err(git_err)?;
    let mut result = tip;
    if plan.head.is_some() {
        let id = plan.local()?;
        if id == tip || repo.graph_descendant_of(id, tip).map_err(git_err)? {
            if choices.is_some() {
                return Err("git_changed");
            }
            track(repo, plan)?;
            return Ok(json!({"status":"current"}));
        }
        if !repo.graph_descendant_of(tip, id).map_err(git_err)? {
            if plan.action != "merge" {
                return Err("git_non_ff");
            }
            let ours = repo.find_commit(id).map_err(git_err)?;
            let mut idx = merge_index(repo, &ours, &theirs)?;
            if idx.has_conflicts() {
                let conflicts = conflict_choices(repo, &mut idx, choices)?;
                if !conflicts.is_empty() {
                    return Ok(
                        json!({"status":"conflicts","tip":tip.to_string(),"conflicts":conflicts}),
                    );
                }
            } else if choices.is_some() {
                return Err("git_changed");
            }
            let (name, email) = author(repo, &Value::Null)?;
            let sig = git2::Signature::now(&name, &email).map_err(git_err)?;
            let tree = repo
                .find_tree(idx.write_tree_to(repo).map_err(git_err)?)
                .map_err(git_err)?;
            let default = format!("Merge {}/{} into {}", plan.name, plan.target, plan.branch);
            let message = resolution
                .and_then(|r| r.message.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&default);
            result = repo
                .commit(None, &sig, &sig, message, &tree, &[&ours, &theirs])
                .map_err(git_err)?;
        } else if choices.is_some() {
            return Err("git_changed");
        }
    } else if choices.is_some() {
        return Err("git_changed");
    }

    let local = plan.local_ref();
    let remote = plan.tracking_ref();
    let tree = repo
        .find_commit(result)
        .and_then(|c| c.tree())
        .map_err(git_err)?;
    let mut tx = repo.transaction().map_err(git_err)?;
    for r in ["HEAD", &local, &remote] {
        tx.lock_ref(r).map_err(git_err)?;
    }
    verify_tip(repo, plan, tip)?;
    tx.set_target(&local, result, None, "NoteLume: pull")
        .map_err(git_err)?;
    safe_update(repo, plan.head.as_deref(), &tree)?;
    tx.commit().map_err(|_| "uncertain")?;
    track(repo, plan).map_err(|_| "git_check_tracking")?;
    Ok(json!({"status": if result == tip {"fastForward"} else {"merged"}, "id":result.to_string()}))
}

fn review_target(args: &Value) -> Result<(Plan, Oid)> {
    let plan: Plan = serde_json::from_value(args["plan"].clone()).map_err(|_| "operation")?;
    if plan.action != "merge" {
        return Err("operation");
    }
    let raw = string(args, "tip")?;
    let tip = Oid::from_str(raw).map_err(|_| "operation")?;
    if tip.to_string() != raw {
        return Err("operation");
    }
    Ok((plan, tip))
}

pub(super) fn resolve_merge(repo: &Repository, args: &Value) -> Result<Value> {
    let (plan, tip) = review_target(args)?;
    let resolution = Resolution::deserialize(args).map_err(|_| "operation")?;
    if resolution.choices.is_empty()
        || resolution.choices.len() > 64
        || resolution
            .message
            .as_ref()
            .is_some_and(|s| s.len() > 8192 || s.contains('\0'))
    {
        return Err("operation");
    }
    let mut total = 0;
    for choice in resolution.choices.values() {
        if let Choice::Edit { text } = choice {
            total += text.len();
            if total > MAX_NOTE {
                return Err("too_large");
            }
        }
    }
    integrate(repo, &plan, tip, Some(&resolution))
}

pub struct Transfer {
    plan: Plan,
    refs: Vec<(String, Oid)>,
}

impl Vault {
    // Only download Git objects here. Application writes and Picker changes
    // are allowed while the transport is waiting for a server.
    pub fn git_transfer(&self, home: &Path, plan: Plan, send: transport::Rpc) -> Result<Transfer> {
        let repo = self.open_git(home, false)?.ok_or("git_no_head")?;
        plan.verify(&repo)?;
        let refs = if plan.action == "push" {
            push(&repo, &plan, send)?;
            Vec::new()
        } else {
            fetch(&repo, &plan, send)?
        };
        Ok(Transfer { plan, refs })
    }

    // Called only after the active grant has been checked again under the
    // same gate as saving, renaming and switching notebooks.
    pub fn git_apply(&self, home: &Path, transfer: Transfer) -> Result<Value> {
        let Transfer { plan, refs } = transfer;
        let repo = self.open_git(home, false)?.ok_or("git_no_head")?;
        if plan.action == "push" {
            plan.verify(&repo)
                .and_then(|_| store_remote(&repo, &plan.tracking_ref(), plan.local()?))
                .and_then(|_| track(&repo, &plan))
                .map_err(|_| "git_check_push")?;
            return Ok(Value::Null);
        }
        plan.verify(&repo)?;
        let mut tip = None;
        for (branch, id) in refs {
            repo.find_commit(id).map_err(|_| "git_changed")?;
            store_remote(&repo, &format!("refs/remotes/{}/{}", plan.name, branch), id)?;
            if branch == plan.target {
                tip = Some(id);
            }
        }
        if plan.action == "fetch" {
            return Ok(Value::Null);
        }
        integrate(&repo, &plan, tip.ok_or("git_remote_branch")?, None)
    }
}
