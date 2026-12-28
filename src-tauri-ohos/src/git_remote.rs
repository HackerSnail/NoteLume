//! Remote Git operations run only after the UI has reviewed the exact
//! repository, branch, current commit, direction and destination. Refresh and
//! history queries never contact a remote. All credentials are per operation.
use super::*;
use git2::{AutotagOption, FetchOptions, PushOptions, RemoteCallbacks};
use std::collections::HashSet;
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
        if !plan.url.starts_with("https://") || self.username.is_empty() || self.token.is_empty()
            || self.username.len() > 256 || self.token.len() > 4096 || self.username.contains(':')
            || self.username.chars().chain(self.token.chars()).any(char::is_control)
        {
            return Err("git_auth");
        }
        Ok(())
    }
}

fn validate_name(name: &str) -> Result<()> {
    if name.is_empty() || name.len() > 100 || name.starts_with(['.', '-'])
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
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
    if raw.len() > 1024 || !raw.is_ascii() || raw.contains(['\\','@','?','#','%'])
        || raw.bytes().any(|b| b.is_ascii_control() || b == b' ')
        || raw.split('/').any(|c| matches!(c, "." | ".."))
    {
        return Err("git_url");
    }
    let value = Url::parse(raw).map_err(|_| "git_url")?;
    let local = value.scheme() == "http" && value.host_str() == Some("127.0.0.1")
        && value.port().is_some_and(|p| p >= 1024);
    if !(value.scheme() == "https" || local)
        || value.host_str().is_none() || !value.username().is_empty() || value.password().is_some()
        || value.as_str() != raw || value.path().len() < 2 || value.path().contains("//")
        || !value.path().bytes().all(|b| b.is_ascii_alphanumeric() || b"/_-.~+".contains(&b))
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
    if names.len() > 128 { return Err("too_large"); }
    names.iter().map(|raw| {
        let name = raw.ok_or("git_remote")?;
        validate_name(name)?;
        Ok(name.to_owned())
    }).collect()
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
        if !names(repo)?.iter().any(|n| n == name) { return Err("git_remote"); }
        repo.remote_set_url(name, &url).map_err(git_err)?;
    }
    if remote_url(repo, name)? != url { return Err("git_layout"); }
    Ok(Value::Null)
}

fn current(repo: &Repository) -> Result<(String, Option<String>)> {
    let head = repo.find_reference("HEAD").map_err(git_err)?;
    let name = head.symbolic_target().and_then(|s| s.strip_prefix("refs/heads/"))
        .filter(|s| valid_branch(s)).ok_or("git_branch")?;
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
            let branch = full.strip_prefix("refs/heads/").filter(|s| valid_branch(s)).ok_or("git_branch")?;
            Ok(Some((name, branch.into())))
        }
        _ => Err("git_layout"),
    }
}

fn track(repo: &Repository, plan: &Plan) -> Result<()> {
    if !plan.set_upstream { return Ok(()); }
    let mut config = identity_config(repo)?;
    let transaction = config.lock().map_err(git_err)?;
    config.set_str(&format!("branch.{}.remote", plan.branch), &plan.name).map_err(git_err)?;
    config.set_str(&format!("branch.{}.merge", plan.branch), &plan.target_ref()).map_err(git_err)?;
    transaction.commit().map_err(git_err)
}

pub(super) fn tracking(repo: &Repository, name_only: bool) -> Result<Value> {
    let Ok((branch, Some(local))) = current(repo) else { return Ok(Value::Null); };
    let Some((name, target)) = upstream(repo, &branch)? else { return Ok(Value::Null); };
    let upstream = format!("{name}/{target}");
    if name_only { return Ok(json!(upstream)); }
    let Ok(id) = repo.refname_to_id(&format!("refs/remotes/{upstream}")) else { return Ok(Value::Null); };
    let (ahead, behind) = repo.graph_ahead_behind(Oid::from_str(&local).map_err(git_err)?, id).map_err(git_err)?;
    Ok(json!({"ahead":ahead,"behind":behind,"upstream":upstream}))
}

impl Plan {
    fn prepare(repo: &Repository, action: &str, preferred: Option<&str>) -> Result<Self> {
        if !matches!(action, "fetch" | "pull" | "merge" | "push") { return Err("operation"); }
        let (branch, head) = current(repo)?;
        if action != "fetch" && head.is_none() { return Err("git_no_head"); }
        if action == "pull" || action == "merge" { clean(repo)?; }
        let upstream = upstream(repo, &branch)?;
        let choices = names(repo)?;
        let default = || choices.iter().find(|s| *s == "origin").or(choices.first())
            .map(String::as_str).ok_or("git_remote");
        let (name, target) = if action == "fetch" {
            (preferred.map_or_else(default, Ok)?.to_owned(), branch.clone())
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
            for key in [format!("branch.{branch}.pushremote"), "remote.pushdefault".into()] {
                if config_string(&cfg, &key)?.is_some_and(|n| n != name) {
                    return Err("git_layout");
                }
            }
        }
        Ok(Self {action:action.into(), url, name, branch, target, head,
            set_upstream: action != "fetch" && upstream.is_none()})
    }

    fn verify(&self, repo: &Repository) -> Result<()> {
        let fresh = Self::prepare(repo, &self.action, Some(&self.name))?;
        if *self != fresh { return Err("git_changed"); }
        Ok(())
    }

    fn local_ref(&self) -> String { format!("refs/heads/{}", self.branch) }
    fn target_ref(&self) -> String { format!("refs/heads/{}", self.target) }
    fn tracking_ref(&self) -> String { format!("refs/remotes/{}/{}", self.name, self.target) }
    fn local(&self) -> Result<Oid> {
        Oid::from_str(self.head.as_deref().ok_or("git_no_head")?).map_err(git_err)
    }
}

pub(super) fn describe_plan(repo: &Repository, args: &Value) -> Result<Value> {
    let plan = Plan::prepare(repo, string(args, "operation")?, args["remote"].as_str())?;
    Ok(json!(plan))
}

fn store_remote(repo: &Repository, full: &str, id: Oid) -> Result<()> {
    if !git2::Reference::is_valid_name(full) { return Err("git_branch"); }
    let previous = match repo.find_reference(full) {
        Ok(r) => Some(r.target().ok_or("git_layout")?),
        Err(e) if e.code() == ErrorCode::NotFound => None,
        Err(e) => return Err(git_err(e)),
    };
    match previous {
        Some(old) if old == id => return Ok(()),
        Some(old) => repo.reference_matching(full, id, true, old, "NoteLume: remote update"),
        None => repo.reference(full, id, false, "NoteLume: remote update"),
    }.map_err(git_err)?;
    Ok(())
}

fn fetch(repo: &Repository, plan: &Plan, send: transport::Rpc) -> Result<Option<Oid>> {
    let all = plan.action == "fetch";
    let refs = transport::run(repo, false, send, |remote| {
        let mut options = FetchOptions::new();
        let mut callbacks = RemoteCallbacks::new();
        callbacks.transfer_progress(|progress| {
            progress.total_objects() <= 100_000 && progress.received_bytes() <= transport::LIMIT
        });
        options.remote_callbacks(callbacks).download_tags(AutotagOption::None).update_fetchhead(false);
        let spec = if all {
            format!("+refs/heads/*:refs/remotes/{}/*", plan.name)
        } else {
            format!("+{}:{}", plan.target_ref(), plan.tracking_ref())
        };
        remote.download(&[spec], Some(&mut options)).map_err(|error| {
            if error.code() == ErrorCode::NotFound { "git_remote_branch" } else { "git_protocol" }
        })?;
        let mut refs = Vec::new();
        let mut seen = HashSet::new();
        for head in remote.list().map_err(git_err)? {
            let Some(name) = head.name().strip_prefix("refs/heads/") else { continue; };
            if !all && name != plan.target { continue; }
            if !valid_branch(name) || name == "HEAD" || !seen.insert(name.to_owned()) { return Err("git_branch"); }
            if refs.len() >= 1000 { return Err("too_large"); }
            let oid = head.oid();
            repo.find_commit(oid).map_err(|_| "git_protocol")?;
            refs.push((name.to_owned(), oid));
        }
        remote.disconnect().map_err(git_err)?;
        Ok(refs)
    })?;
    plan.verify(repo)?;
    let mut selected = None;
    for (branch, id) in refs {
        store_remote(repo, &format!("refs/remotes/{}/{}", plan.name, branch), id)?;
        if branch == plan.target { selected = Some(id); }
    }
    Ok(selected)
}

fn push(repo: &Repository, plan: &Plan, send: transport::Rpc) -> Result<()> {
    let id = plan.local()?;
    let src = plan.local_ref();
    let dst = plan.target_ref();
    transport::run(repo, true, send, |remote| {
        let mut rejected = false;
        {
            let mut callbacks = RemoteCallbacks::new();
            callbacks.push_negotiation(|updates| {
                if updates.len() == 1 && updates[0].src_refname() == Some(src.as_str())
                    && updates[0].dst_refname() == Some(dst.as_str()) && updates[0].dst() == id
                { Ok(()) } else { Err(git2::Error::from_str("branch changed")) }
            });
            callbacks.push_update_reference(|name, reason| {
                if name != dst || reason.is_some() { rejected = true; }
                Ok(())
            });
            let mut options = PushOptions::new();
            options.remote_callbacks(callbacks).packbuilder_parallelism(1);
            remote.push(&[format!("{src}:{dst}")], Some(&mut options))
                .map_err(|error| match error.code() {
                    ErrorCode::NotFastForward => "git_non_ff",
                    _ => "git_rejected",
                })?;
        }
        if rejected { return Err("git_rejected"); }
        Ok(())
    })?;
    plan.verify(repo).map_err(|_| "git_check_push")?;
    store_remote(repo, &plan.tracking_ref(), id).and_then(|_| track(repo, plan)).map_err(|_| "git_check_push")
}

impl Vault {
    pub fn git_sync(&self, home: &Path, plan: Plan, send: transport::Rpc) -> Result<Value> {
        let repo = self.open_git(home, false)?.ok_or("git_no_head")?;
        plan.verify(&repo)?;
        if plan.action == "push" {
            push(&repo, &plan, send)?;
        } else {
            let tip = fetch(&repo, &plan, send)?;
            if plan.action != "fetch" {
                // Recheck both the directory layout and the live worktree
                // after the network wait, before changing any notebook file.
                let checked = self.open_git(home, false)?.ok_or("git_no_head")?;
                return integrate(&checked, &plan, tip.ok_or("git_remote_branch")?, None);
            }
        }
        Ok(Value::Null)
    }
}
