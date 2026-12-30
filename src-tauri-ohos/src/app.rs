//! The async plugin callback never takes the command gate. Disk work runs off the UI thread.
use crate::vault::{self, Draft, Note, Result, Save, Saved, Session, StoredDraft, Vault, MAX_NOTE};
use crate::{note_history, note_recovery, note_storage, shared, storage_guard};
use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{path::Path, sync::Arc};
use tauri::{plugin::PluginHandle, Manager, State, Wry};
use tokio::sync::Mutex;

#[derive(Deserialize)]
struct Reply {
    status: String,
    value: Option<String>,
    device: Option<String>,
    uri: Option<String>,
    name: Option<String>,
    path: Option<String>,
    persisted: Option<bool>,
}

impl Reply {
    fn open(self, generation: u64) -> Result<Vault> {
        Vault::open(
            self.uri.ok_or("unsupported")?,
            self.name.ok_or("unsupported")?,
            Path::new(&self.path.ok_or("unsupported")?),
            generation,
        )
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Record {
    locked: Option<String>,
    // Includes uncommitted new grants in case the process dies while selecting a folder.
    cleanup: Vec<String>,
}

impl Record {
    fn read(dir: &Dir) -> Result<Self> {
        match vault::read_limited(dir, "workspace.json", 1024 * 1024) {
            Ok(data) => serde_json::from_slice(&data).map_err(|_| "io"),
            Err("not_found") => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    fn write(&self, dir: &Dir) -> Result<()> {
        let bytes = serde_json::to_vec(self).map_err(|_| "io")?;
        vault::store_private(dir, "workspace.json", &bytes)
    }

    fn defer(&mut self, uri: &str) {
        if !self.cleanup.iter().any(|u| u == uri) {
            self.cleanup.push(uri.to_owned());
        }
    }
}

#[derive(Serialize)]
struct Opened {
    session: Session,
    name: String,
    temporary: bool,
    #[serde(flatten)]
    contents: Contents,
}

#[derive(Serialize)]
struct Contents {
    files: Vec<String>,
    drafts: Vec<String>,
}

impl Contents {
    fn read(vault: &Vault, private: &Dir) -> Result<Self> {
        Ok(Self {
            files: vault.scan()?,
            drafts: vault.list_drafts(private)?,
        })
    }
}

#[derive(Default)]
struct Active {
    generation: u64,
    archive: Option<vault::export::Archive>,
    clips: Option<crate::clip_inbox::Server>,
    vault: Option<Arc<Vault>>,
    revoked: bool,
    temporary: bool,
    // Only populated after a Picker grant was verified but could not be persisted.
    pending_once: Option<String>,
    qd_files: bool,
}

struct Bridge {
    plugin: PluginHandle<Wry>,
    private: Arc<Dir>,
    home: std::path::PathBuf,
    // Serialize switches, reads and writes. Nothing in the N-API response path waits for this.
    gate: Mutex<Active>,
    // libgit2 uses a process-global config search path. Keep its operations
    // serialized independently of the notebook I/O gate.
    git: Mutex<()>,
}

async fn disk<T: Send + 'static>(job: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| "io")?
}

impl Bridge {
    async fn call(&self, command: &str, payload: serde_json::Value) -> Result<Reply> {
        let reply: Reply = self
            .plugin
            .run_mobile_plugin_async(command, payload)
            .await
            .map_err(|_| "bridge")?;
        match reply.status.as_str() {
            "ok" => Ok(reply),
            "unsupported" => Err("unsupported"),
            "too_large" => Err("too_large"),
            "cancelled" => Err("cancelled"),
            "not_found" => Err("not_found"),
            "permission_lost" => Err("permission_lost"),
            "temporary_available" => Err("temporary_available"),
            "ai_key" => Err("ai_key"),
            "ai_network" => Err("ai_network"),
            "ai_redirect" => Err("ai_redirect"),
            "ai_busy" => Err("ai_busy"),
            "qd_missing" => Err("qd_missing"),
            "qd_network" => Err("qd_network"),
            "image_url" => Err("image_url"),
            "image_format" => Err("image_format"),
            "image_batch" => Err("image_batch"),
            "image_large" => Err("image_large"),
            "image_network" => Err("image_network"),
            "image_copy" => Err("image_copy"),
            "image_busy" => Err("image_busy"),
            "clipboard_error" => Err("clipboard_error"),
            "clipboard_large" => Err("clipboard_large"),
            "git_network" => Err("git_network"),
            "git_auth" => Err("git_auth"),
            "git_redirect" => Err("git_redirect"),
            "git_protocol" => Err("git_protocol"),
            "git_remote" => Err("git_remote"),
            "git_busy" => Err("git_busy"),
            _ => Err("io"),
        }
    }

    async fn cleanup(&self, record: &mut Record) {
        let pending = std::mem::take(&mut record.cleanup);
        if pending.is_empty() {
            return;
        }
        for uri in pending {
            if record.locked.as_ref() != Some(&uri)
                && self
                    .call("release", json!({ "uri": uri, "keep": record.locked }))
                    .await
                    .is_err()
            {
                record.defer(&uri);
            }
        }
        // The last complete record still contains pending grants if this write fails.
        let _ = record.write(&self.private);
    }

    async fn checked_vault(&self, active: &mut Active, token: &Session) -> Result<Arc<Vault>> {
        let vault = active.vault.clone().ok_or("stale")?;
        vault.authorize(token)?;
        if active.revoked {
            return Err("permission_lost");
        }
        if !vault.is_scratch()
            && self
                .call(
                    if active.temporary {
                        "checkOnce"
                    } else {
                        "check"
                    },
                    json!({ "uri": vault.uri }),
                )
                .await
                .is_err()
        {
            active.revoked = true;
            active.archive = None;
            active.clips = None;
            let _ = self.call("aiStopAll", json!({})).await;
            return Err("permission_lost");
        }
        Ok(vault)
    }

    async fn access<T: Send + 'static>(
        &self,
        token: Session,
        job: impl FnOnce(&Vault, &Dir) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let mut active = self.gate.lock().await;
        let vault = self.checked_vault(&mut active, &token).await?;
        let private = self.private.clone();
        let result = disk(move || job(&vault, &private)).await;
        if matches!(result, Err("permission_lost")) {
            active.revoked = true;
            active.clips = None;
            active.archive = None;
            let _ = self.call("aiStopAll", json!({})).await;
        }
        result
    }
}

#[tauri::command]
async fn patch_settings_json(
    app: tauri::AppHandle,
    changes: Vec<serde_json::Value>,
) -> std::result::Result<(), String> {
    if !crate::ai::settings_safe(&changes) {
        return Err("ai_key".to_string());
    }
    let changes = changes
        .into_iter()
        .map(serde_json::from_value)
        .collect::<std::result::Result<Vec<storage_guard::SettingChange>, _>>()
        .map_err(|_| "encoding".to_string())?;
    storage_guard::patch_settings_json(app, changes).await
}

#[tauri::command]
async fn qd_vault_files(host: State<'_, Bridge>, session: Session, enabled: bool) -> Result<bool> {
    let mut active = host.gate.lock().await;
    host.checked_vault(&mut active, &session).await?;
    active.qd_files = enabled;
    Ok(enabled)
}

#[tauri::command]
async fn qd_eval(
    host: State<'_, Bridge>,
    session: Option<Session>,
    md: String,
    dir: Option<String>,
) -> Result<serde_json::Value> {
    if md.len() > MAX_NOTE {
        return Err("too_large");
    }
    let Some(token) = session else {
        // Offline edits can still use builtins; no vault or package I/O.
        return disk(move || Ok(shared::qd_without_files(md))).await;
    };
    let mut active = host.gate.lock().await;
    let vault = host.checked_vault(&mut active, &token).await?;
    let allowed = active.qd_files;
    let private = host.private.clone();
    disk(move || vault::qd_inputs::evaluate(&vault, &private, md, dir, allowed)).await
}

async fn registry_fetch(host: &Bridge, token: &Session, url: String) -> Result<String> {
    {
        let mut active = host.gate.lock().await;
        host.checked_vault(&mut active, token).await?;
    }
    // The network operation must not hold the gate used for saves.
    let response = host.call("qdFetch", json!({ "url": url })).await?;
    let body = response.value.ok_or("qd_network")?;
    if body.len() > 512 * 1024 {
        return Err("too_large");
    }
    Ok(body)
}

#[tauri::command]
async fn qd_package_install(
    host: State<'_, Bridge>,
    session: Session,
    reference: String,
) -> Result<String> {
    use vault::qd_packages::{install, Manifest, Reference};
    let package = Reference::parse(&reference)?;
    let versions = if package.version.is_none() {
        registry_fetch(&host, &session, package.listing()).await?
    } else {
        String::new()
    };
    let base = package.base(&package.resolve(&versions)?)?;
    let raw = registry_fetch(&host, &session, format!("{base}atom.toml")).await?;
    let manifest = Manifest::parse(&raw)?;
    let source = registry_fetch(&host, &session, format!("{base}{}", manifest.entry)).await?;
    host.access(session, move |_, private| {
        install(private, &package.name, &manifest.version, source.as_bytes())
    })
    .await
}

#[tauri::command]
async fn harmony_ai(
    host: State<'_, Bridge>,
    session: Session,
    request: crate::ai::Request,
) -> Result<serde_json::Value> {
    let start = request.needs_access();
    let (operation, payload) =
        request.prepare(session.generation, &crate::note_storage::unique_id())?;
    let result = if start {
        // Start under the same gate as a Picker switch. A pending stream read
        // must never hold this gate or delay a save, cancellation or switch.
        let mut active = host.gate.lock().await;
        host.checked_vault(&mut active, &session).await?;
        host.call(operation, payload).await?
    } else {
        if operation != "aiCancel" {
            let active = host.gate.lock().await;
            active.vault.as_ref().ok_or("stale")?.authorize(&session)?;
            if active.revoked {
                return Err("permission_lost");
            }
        }
        host.call(operation, payload).await?
    };
    result
        .value
        .map(|value| serde_json::from_str(&value).map_err(|_| "bridge"))
        .unwrap_or(Ok(serde_json::Value::Null))
}

#[tauri::command]
async fn commit_clip(
    host: State<'_, Bridge>,
    session: Session,
    clip: vault::clip_write::Clip,
    id: Option<u64>,
) -> Result<String> {
    let mut active = host.gate.lock().await;
    let vault = host.checked_vault(&mut active, &session).await?;
    if let Some(id) = id {
        active.clips.as_ref().ok_or("stale")?.check_first(id)?;
    }
    let private = host.private.clone();
    let result = disk(move || vault.commit_clip(&private, clip)).await;
    if matches!(result, Err("permission_lost")) {
        active.revoked = true;
        active.clips = None;
        active.archive = None;
        let _ = host.call("aiStopAll", json!({})).await;
    } else if let (Ok(_), Some(id)) = (&result, id) {
        // The vault gate excludes a second save/discard of the same item.
        // A post-commit UI failure must never trigger a duplicate write.
        if crate::clip_inbox::run(
            &mut active.clips,
            crate::clip_inbox::Request::Resolve { id },
        )
        .is_err()
        {
            active.clips = None;
        }
    }
    result
}

#[tauri::command]
async fn clip_inbox(
    host: State<'_, Bridge>,
    session: Session,
    request: crate::clip_inbox::Request,
) -> Result<serde_json::Value> {
    let mut active = host.gate.lock().await;
    host.checked_vault(&mut active, &session).await?;
    crate::clip_inbox::run(&mut active.clips, request)
}

#[tauri::command]
async fn fetch_remote_image_data_uri(
    host: State<'_, Bridge>,
    session: Session,
    url: String,
) -> Result<String> {
    vault::images::endpoint(&url)?;
    {
        let mut active = host.gate.lock().await;
        host.checked_vault(&mut active, &session).await?;
    }
    // Never delay autosave while the network or an image decoder is busy.
    let reply = host.call("imageFetch", json!({ "url": url })).await?;
    let uri = reply.value.ok_or("image_format")?;
    let uri = disk(move || {
        vault::images::checked(&uri, true)?;
        Ok(uri)
    })
    .await?;
    let mut active = host.gate.lock().await;
    host.checked_vault(&mut active, &session).await?;
    Ok(uri)
}

#[tauri::command]
async fn image_output(
    host: State<'_, Bridge>,
    session: Session,
    data_uri: String,
    ticket: Option<String>,
) -> Result<Option<String>> {
    let data = disk(move || vault::images::checked(&data_uri, false).map(str::to_owned)).await?;
    // The Picker ran before this call. A switch/revocation during selection
    // must not grant access to an image cached by a previous session.
    let mut active = host.gate.lock().await;
    host.checked_vault(&mut active, &session).await?;
    let command = if ticket.is_some() {
        "saveImage"
    } else {
        "imageCopy"
    };
    let reply = host
        .call(command, json!({ "data": data, "ticket": ticket }))
        .await?;
    Ok(reply.value)
}

#[tauri::command]
async fn harmony_system(
    host: State<'_, Bridge>,
    action: String,
    args: serde_json::Value,
) -> Result<serde_json::Value> {
    if !matches!(
        action.as_str(),
        "checkUpdate"
            | "showUpdate"
            | "window"
            | "pickNote"
            | "takeDocument"
            | "pickDocx"
            | "pickSkill"
            | "pickShot"
            | "pickImages"
            | "copyText"
            | "requestPaste"
            | "url"
            | "save"
            | "export"
    ) {
        return Err("unsupported");
    }
    let reply = host.call(&action, args).await?;
    reply
        .value
        .map(|v| serde_json::from_str(&v).map_err(|_| "bridge"))
        .unwrap_or(Ok(serde_json::Value::Null))
}

#[tauri::command]
async fn chat_archive(
    host: State<'_, Bridge>,
    session: Session,
    name: String,
    data: Option<String>,
) -> Result<Option<String>> {
    host.access(session, move |vault, private| {
        let id = vault::digest(format!("{}\0{name}", vault.session.vault_id).as_bytes());
        let leaf = format!("chat-{id}.json");
        if let Some(content) = data {
            if content.len() > MAX_NOTE {
                return Err("too_large");
            }
            serde_json::from_str::<serde_json::Value>(&content).map_err(|_| "encoding")?;
            vault::store_private(private, &leaf, content.as_bytes())?;
            return Ok(None);
        }
        match vault::read_limited(private, &leaf, MAX_NOTE) {
            Ok(bytes) => Ok(Some(String::from_utf8(bytes).map_err(|_| "encoding")?)),
            Err("not_found") => Ok(None),
            Err(err) => Err(err),
        }
    })
    .await
}

#[tauri::command]
async fn harmony_info(host: State<'_, Bridge>) -> Result<String> {
    host.call("info", json!({}))
        .await?
        .device
        .ok_or("unsupported")
}

#[tauri::command]
async fn open_scratch(host: State<'_, Bridge>, seed: Vec<(String, String)>) -> Result<Opened> {
    let mut active = host.gate.lock().await;
    if active.vault.is_some() {
        host.call("aiStopAll", json!({})).await?;
    }
    let generation = active.generation.checked_add(1).ok_or("stale")?;
    let private = host.private.clone();
    let (vault, contents) = disk(move || {
        let vault = Vault::scratch(&private, generation)?;
        let mut contents = Contents::read(&vault, &private)?;
        if contents.files.is_empty() && contents.drafts.is_empty() {
            for (rel, text) in seed.into_iter().take(2) {
                vault.save(
                    &private,
                    &Save {
                        rel,
                        text,
                        edit_version: 0,
                        expected_disk_version: None,
                    },
                )?;
            }
            contents = Contents::read(&vault, &private)?;
        }
        Ok((vault, contents))
    })
    .await?;
    let opened = Opened {
        session: vault.session.clone(),
        name: vault.name.clone(),
        temporary: false,
        contents,
    };
    *active = Active {
        generation,
        vault: Some(Arc::new(vault)),
        ..Active::default()
    };
    Ok(opened)
}

#[tauri::command]
async fn open_vault(host: State<'_, Bridge>, action: String) -> Result<Option<Opened>> {
    let mut active = host.gate.lock().await;
    if active.vault.is_some() && action != "cancel" {
        host.call("aiStopAll", json!({})).await?;
    }
    let pending = active.pending_once.take();
    let temporary = action == "once";
    let mut record = Record::read(&host.private)?;
    host.cleanup(&mut record).await;
    if action == "cancel" {
        return Ok(None);
    }
    if action == "disconnect" {
        active.archive = None;
        active.clips = None;
        if let Some(old) = record.locked.take() {
            record.defer(&old);
        }
        record.write(&host.private)?;
        active.vault = None;
        host.cleanup(&mut record).await;
        return Ok(None);
    }

    let generation = active.generation.checked_add(1).ok_or("stale")?;
    let (uri, persist) = match action.as_str() {
        "once" => (pending.ok_or("stale")?, false),
        "resume" => {
            active.vault = None;
            let Some(uri) = record.locked.clone() else {
                return Ok(None);
            };
            (uri, false)
        }
        "select" | "reconnect" => {
            let picked = host.call("pick", json!({})).await?;
            let existing = picked.persisted.ok_or("permission_lost")?;
            // Reconnection keeps live edits. Reject a different selection
            // before reading its contents or changing the startup grant.
            if action == "reconnect" {
                let previous = active.vault.as_ref().ok_or("stale")?;
                previous.check_reconnect(picked.uri.as_deref(), picked.name.as_deref())?;
            }
            // Probe temporary access before requesting a durable grant. Don't trust URI text.
            let candidate = disk(move || picked.open(generation)).await?;
            if !existing && record.locked.as_ref() != Some(&candidate.uri) {
                record.defer(&candidate.uri);
                record.write(&host.private)?;
            }
            (candidate.uri, !existing)
        }
        _ => return Err("unsupported"),
    };

    let next = async {
        let grant = host
            .call(
                if temporary {
                    "checkOnce"
                } else if persist {
                    "persist"
                } else {
                    "restore"
                },
                json!({ "uri": uri }),
            )
            .await?;
        if grant.uri.as_ref() != Some(&uri) {
            return Err("permission_lost");
        }
        let private = host.private.clone();
        disk(move || {
            let vault = grant.open(generation)?;
            let contents = Contents::read(&vault, &private)?;
            Ok((vault, contents))
        })
        .await
    }
    .await;
    let (vault, contents) = match next {
        Ok(value) => value,
        Err(error) => {
            if persist && error == "temporary_available" {
                active.pending_once = Some(uri.clone());
            }
            host.cleanup(&mut record).await;
            return Err(error);
        }
    };

    // A one-time visit does not change or revoke the previous startup grant.
    if !temporary && record.locked.as_ref() != Some(&uri) {
        if let Some(old) = record.locked.replace(uri.clone()) {
            record.defer(&old);
        }
        record.cleanup.retain(|item| *item != uri);
        record.write(&host.private)?;
    }
    let opened = Opened {
        session: vault.session.clone(),
        name: vault.name.clone(),
        temporary,
        contents,
    };
    *active = Active {
        generation,
        vault: Some(Arc::new(vault)),
        temporary,
        ..Active::default()
    };
    host.cleanup(&mut record).await;
    Ok(Some(opened))
}

#[tauri::command]
async fn scan_vault(host: State<'_, Bridge>, session: Session) -> Result<Contents> {
    host.access(session, Contents::read).await
}

#[tauri::command]
async fn read_draft(
    host: State<'_, Bridge>,
    session: Session,
    rel: String,
) -> Result<Option<StoredDraft>> {
    host.access(session, move |vault, private| {
        vault.read_draft(private, &rel)
    })
    .await
}

#[tauri::command]
async fn update_draft(
    host: State<'_, Bridge>,
    session: Session,
    rel: String,
    expected: Option<String>,
    draft: Option<Draft>,
) -> Result<Option<String>> {
    let active = host.gate.lock().await;
    let vault = active.vault.clone().ok_or("stale")?;
    vault.authorize(&session)?;
    // Losing a folder grant must never prevent an in-memory edit from being
    // rescued in the private sandbox. No external files are opened here.
    if active.revoked && draft.is_none() {
        return Err("permission_lost");
    }
    let private = host.private.clone();
    disk(move || vault.update_draft(&private, &rel, expected.as_deref(), draft)).await
}

#[tauri::command]
async fn read_md_file(host: State<'_, Bridge>, session: Session, rel: String) -> Result<Note> {
    host.access(session, move |vault, _| vault.read(&rel)).await
}

#[tauri::command]
async fn read_backup(host: State<'_, Bridge>, session: Session, rel: String) -> Result<String> {
    host.access(session, move |vault, private| {
        let key = vault.key(&rel)?;
        let bytes = vault::read_limited(private, &format!("{key}.bak"), MAX_NOTE)?;
        String::from_utf8(bytes).map_err(|_| "encoding")
    })
    .await
}

#[tauri::command]
async fn write_md_file(host: State<'_, Bridge>, session: Session, input: Save) -> Result<Saved> {
    if input.expected_disk_version.is_some() {
        return Err("conflict");
    }
    host.access(session, move |vault, private| vault.save(private, &input))
        .await
}

#[tauri::command]
async fn save_note_if_current(
    host: State<'_, Bridge>,
    session: Session,
    args: vault::NoteWrite,
) -> Result<vault::NoteResult> {
    let home = host.home.clone();
    host.access(session, move |vault, private| {
        let root = history_root(&home, vault)?;
        vault.conditional_save(private, &args, |previous| {
            if args.mode == vault::Mode::Replace {
                note_history::save_snapshot(&root, &args.path, previous).map_err(|_| "backup")?;
            }
            note_history::save_previous(&root, &args.path, previous).map_err(|_| "backup")
        })
    })
    .await
}

fn history_root(home: &Path, vault: &Vault) -> Result<std::path::PathBuf> {
    let base = note_storage::private_dir(&home.join("history")).map_err(|_| "backup")?;
    note_storage::private_dir(&base.join(&vault.session.vault_id)).map_err(|_| "backup")
}

#[tauri::command]
async fn note_history(
    host: State<'_, Bridge>,
    session: Session,
    action: String,
    path: Option<String>,
    content: Option<String>,
) -> Result<serde_json::Value> {
    let home = host.home.clone();
    host.access(session, move |vault, _| {
        let root = history_root(&home, vault)?;
        let root = root.to_str().ok_or("backup")?.to_owned();
        match action.as_str() {
            "list" => {
                if let Some(ref rel) = path {
                    vault::validate(rel)?;
                }
                Ok(json!(
                    note_history::list_backups(root, path).map_err(|_| "backup")?
                ))
            }
            "read" => Ok(json!(note_history::read_backup(
                root,
                path.ok_or("escape")?
            )
            .map_err(|_| "backup")?)),
            "write" => {
                let rel = path.ok_or("escape")?;
                vault::validate(&rel)?;
                let text = content.ok_or("encoding")?;
                if text.len() > MAX_NOTE {
                    return Err("too_large");
                }
                Ok(json!(note_history::save_snapshot(
                    Path::new(&root),
                    &rel,
                    &text
                )
                .map_err(|_| "backup")?))
            }
            _ => Err("unsupported"),
        }
    })
    .await
}

#[tauri::command]
async fn local_git(
    host: State<'_, Bridge>,
    session: Session,
    action: String,
    args: serde_json::Value,
) -> Result<serde_json::Value> {
    // The panel requests status and history concurrently. Queue these
    // without taking the notebook gate until the previous Git call ends.
    let _lock = host.git.lock().await;
    let home = host.home.clone();
    host.access(session, move |v, _| v.git(&home, &action, args))
        .await
}

#[tauri::command]
async fn git_cancel(host: State<'_, Bridge>, session: Session, id: String) -> Result<()> {
    let active = host.gate.lock().await;
    active.vault.as_ref().ok_or("stale")?.authorize(&session)?;
    host.call("gitEnd", json!({"id": id})).await?;
    Ok(())
}

#[tauri::command]
async fn git_sync(
    host: State<'_, Bridge>,
    session: Session,
    id: String,
    plan: vault::Plan,
    credentials: vault::Credentials,
) -> Result<serde_json::Value> {
    use tokio::sync::{mpsc, oneshot};
    let _lock = host.git.try_lock().map_err(|_| "git_busy")?;
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("operation");
    }
    credentials.check(&plan)?;
    let authorization = if credentials.username.is_empty() {
        String::new()
    } else {
        format!(
            "Basic {}",
            shared::b64_encode(
                format!("{}:{}", credentials.username, credentials.token).as_bytes()
            )
        )
    };
    drop(credentials);
    let vault = {
        let mut active = host.gate.lock().await;
        let vault = host.checked_vault(&mut active, &session).await?;
        host.call("gitBegin", json!({"id":id})).await?;
        vault
    };
    let (outgoing, mut requests) =
        mpsc::channel::<(vault::Exchange, oneshot::Sender<Result<Vec<u8>>>)>(1);
    let send: vault::Rpc = Arc::new(move |request| {
        let (reply, incoming) = oneshot::channel();
        outgoing
            .blocking_send((request, reply))
            .map_err(|_| "cancelled")?;
        incoming.blocking_recv().map_err(|_| "cancelled")?
    });
    let home = host.home.clone();
    let url = plan.url.clone();
    let pushing = plan.action == "push";
    // The transport callback is synchronous. Only its worker thread waits
    // for replies. Neither the runtime nor a pending edit waits on HTTP.
    let worker =
        tauri::async_runtime::spawn_blocking(move || vault.git_transfer(&home, plan, send));
    let mut sent_push = false;
    while let Some((exchange, reply)) = requests.recv().await {
        let answer = async {
            {
                let mut active = host.gate.lock().await;
                host.checked_vault(&mut active, &session).await?;
            }
            sent_push |= pushing && exchange.body.is_some();
            let payload = json!({"id":id,"url":url,"service":exchange.service,
                "body":exchange.body.as_deref().map(shared::b64_encode),"authorization":authorization});
            let body = host.call("gitRpc", payload).await?.value.ok_or("git_protocol")?;
            if body.len() > 22_369_624 { return Err("too_large"); }
            shared::b64_decode(&body).map_err(|_| "git_protocol")
        }.await;
        let _ = reply.send(answer);
    }
    let transfer = worker
        .await
        .map_err(|_| "git_network")
        .and_then(|result| result);
    let mut active = host.gate.lock().await;
    let ended = host.call("gitEnd", json!({"id":id})).await;
    let transfer = transfer.map_err(|err| {
        if sent_push && !matches!(err, "git_rejected" | "git_auth" | "git_non_ff") {
            "git_check_push"
        } else {
            err
        }
    })?;
    let check_push = |err| if sent_push { "git_check_push" } else { err };
    ended.map_err(check_push)?;
    let vault = host
        .checked_vault(&mut active, &session)
        .await
        .map_err(check_push)?;
    let home = host.home.clone();
    let result = disk(move || vault.git_apply(&home, transfer)).await;
    if matches!(result, Err("permission_lost")) {
        active.revoked = true;
        active.clips = None;
        active.archive = None;
        let _ = host.call("aiStopAll", json!({})).await;
    }
    result.map_err(check_push)
}

#[tauri::command]
async fn pick_nearby(
    host: State<'_, Bridge>,
    session: Session,
    rel: String,
) -> Result<serde_json::Value> {
    // A Picker can stay open indefinitely. Do not hold the vault gate while
    // it is visible. A new grant invalidates even an already selected item.
    let args = host
        .access(session.clone(), move |v, _| {
            Ok(json!({"uri": v.uri, "directory": v.picker_directory(&rel)?}))
        })
        .await?;
    let result = host.call("pickNearby", args).await?;
    let mut active = host.gate.lock().await;
    host.checked_vault(&mut active, &session).await?;
    serde_json::from_str(&result.value.ok_or("bridge")?).map_err(|_| "bridge")
}

#[tauri::command]
async fn vault_files(
    host: State<'_, Bridge>,
    session: Session,
    request: vault::Request,
) -> Result<serde_json::Value> {
    host.access(session, move |vault, private| vault.files(private, request))
        .await
}

#[tauri::command]
async fn private_daily(
    host: State<'_, Bridge>,
    session: Session,
    request: vault::Request,
) -> Result<serde_json::Value> {
    host.access(session, move |_, private| request.private_daily(private))
        .await
}

#[tauri::command]
async fn docx_commit(
    host: State<'_, Bridge>,
    session: Session,
    args: crate::docx_import::DocxCommitArgs,
) -> Result<serde_json::Value> {
    host.access(session, move |v, private| {
        crate::word::commit(v, private, args)
    })
    .await
}

async fn save_bundle(host: &Bridge, name: String, file: cap_std::fs::File) -> Result<bool> {
    use std::os::fd::AsRawFd;
    let size = file.metadata().map_err(|_| "io")?.len();
    // The ability and Rust run in the same process. Only the native
    // plugin receives this open descriptor, never the web interface.
    let result = host
        .call(
            "saveBundle",
            json!({
                "name": name, "sourceFd": file.as_raw_fd(), "size": size
            }),
        )
        .await;
    drop(file);
    match result {
        Ok(_) => Ok(true),
        Err("cancelled") => Ok(false),
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn export_pdf(
    host: State<'_, Bridge>,
    session: Session,
    name: String,
    landscape: bool,
) -> Result<bool> {
    if name.len() > 255
        || !name.ends_with(".pdf")
        || name.starts_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("escape");
    }
    {
        let mut active = host.gate.lock().await;
        host.checked_vault(&mut active, &session).await?;
    }
    match host
        .call("savePdf", json!({"name":name, "landscape":landscape}))
        .await
    {
        Ok(_) => Ok(true),
        Err("cancelled") => Ok(false),
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn export_html(
    host: State<'_, Bridge>,
    session: Session,
    id: String,
    html: vault::export::Html,
) -> Result<bool> {
    let (name, file) = host
        .access(session, move |vault, private| {
            html.stage(vault, private, &id)
        })
        .await?;
    save_bundle(&host, name, file).await
}

#[tauri::command]
async fn export_archive(
    host: State<'_, Bridge>,
    session: Session,
    id: String,
    step: vault::export::Step,
) -> Result<bool> {
    use vault::export::{Archive, Format, Step};
    let mut active = host.gate.lock().await;
    let vault = host.checked_vault(&mut active, &session).await?;
    if let Step::Begin { format } = step {
        if active.archive.is_some() {
            return Err("busy");
        }
        let private = host.private.clone();
        active.archive = Some(disk(move || Archive::new(&private, id, format)).await?);
        return Ok(true);
    }
    if !active.archive.as_ref().is_some_and(|item| item.id == id) {
        return Err("stale");
    }
    // Take ownership so every failed write invalidates the entire job, even
    // if the shared site exporter catches an error and moves to the next page.
    let archive = active.archive.take().ok_or("stale")?;
    match step {
        Step::Abort => return Ok(true),
        Step::Finish => {
            let suffix = if archive.format == Format::Site {
                "site"
            } else {
                "markdown"
            };
            let file = disk(move || archive.finish()).await?;
            let name = format!("NoteLume-{suffix}.zip");
            drop(active);
            return save_bundle(&host, name, file).await;
        }
        _ => {}
    }
    active.archive = Some(
        disk(move || {
            let mut archive = archive;
            match step {
                Step::Text { path, content } => archive.text(&path, &content)?,
                Step::Images { paths } => archive.images(&vault, paths)?,
                _ => return Err("operation"),
            }
            Ok(archive)
        })
        .await?,
    );
    Ok(true)
}

#[tauri::command]
async fn export_docx(
    host: State<'_, Bridge>,
    session: Session,
    ir: serde_json::Value,
    ticket: String,
) -> Result<serde_json::Value> {
    let home = host.home.clone();
    let mut result = host
        .access(session, move |v, private| {
            crate::word::export(v, private, &home, ir)
        })
        .await?;
    host.call(
        "export",
        json!({ "ticket":ticket,"data":result["data"].take() }),
    )
    .await?;
    result["outPath"] = json!(ticket);
    Ok(result)
}

#[tauri::mobile_entry_point]
pub fn run() {
    let plugin = tauri::plugin::Builder::<Wry>::new("vault")
        .setup(|app, api| {
            let plugin = api.register_ohos_plugin()?;
            let files = tauri::plugin::mobile::ohos_plugin_directory("files")?;
            let private = Arc::new(Dir::open_ambient_dir(&files, cap_std::ambient_authority())?);
            app.manage(Bridge {
                plugin,
                private,
                home: files,
                gate: Mutex::default(),
                git: Mutex::default(),
            });
            Ok(())
        })
        .build();

    tauri::Builder::default()
        .plugin(plugin)
        .manage(note_recovery::DraftLeases::default())
        .invoke_handler(tauri::generate_handler![
            shared::set_ui_lang,
            shared::read_settings_json,
            shared::md_to_pm_json,
            qd_eval,
            qd_vault_files,
            qd_package_install,
            fetch_remote_image_data_uri,
            image_output,
            harmony_system,
            clip_inbox,
            commit_clip,
            harmony_ai,
            chat_archive,
            crate::word::preview_word,
            docx_commit,
            export_archive,
            export_pdf,
            export_html,
            export_docx,
            patch_settings_json,
            note_recovery::write_note_draft,
            note_recovery::finish_note_draft,
            note_recovery::list_note_drafts,
            note_recovery::read_note_draft,
            note_recovery::forget_note_draft,
            save_note_if_current,
            pick_nearby,
            vault_files,
            private_daily,
            local_git,
            git_sync,
            git_cancel,
            note_history,
            harmony_info,
            open_vault,
            open_scratch,
            scan_vault,
            read_md_file,
            write_md_file,
            read_backup,
            read_draft,
            update_draft
        ])
        .run(tauri::generate_context!())
        .expect("NoteLume failed to start");
}
