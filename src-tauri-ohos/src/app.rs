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
    vault: Option<Arc<Vault>>,
    revoked: bool,
    temporary: bool,
    // Only populated after a Picker grant was verified but could not be persisted.
    pending_once: Option<String>,
}

struct Bridge {
    plugin: PluginHandle<Wry>,
    private: Arc<Dir>,
    home: std::path::PathBuf,
    // Serialize switches, reads and writes. Nothing in the N-API response path waits for this.
    gate: Mutex<Active>,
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

    async fn access<T: Send + 'static>(
        &self,
        token: Session,
        job: impl FnOnce(&Vault, &Dir) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let mut active = self.gate.lock().await;
        let vault = active.vault.clone().ok_or("stale")?;
        vault.authorize(&token)?;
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
            return Err("permission_lost");
        }
        let private = self.private.clone();
        let result = disk(move || job(&vault, &private)).await;
        if matches!(result, Err("permission_lost")) {
            active.revoked = true;
        }
        result
    }
}

#[tauri::command]
async fn harmony_system(
    host: State<'_, Bridge>,
    action: String,
    args: serde_json::Value,
) -> Result<serde_json::Value> {
    if !matches!(
        action.as_str(),
        "checkUpdate" | "showUpdate" | "pickNote" | "pickDocx" | "url" | "save" | "export"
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
    let pending = active.pending_once.take();
    let temporary = action == "once";
    let mut record = Record::read(&host.private)?;
    host.cleanup(&mut record).await;
    if action == "cancel" {
        return Ok(None);
    }
    if action == "disconnect" {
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
        "select" => {
            let picked = host.call("pick", json!({})).await?;
            let existing = picked.persisted.ok_or("permission_lost")?;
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
    let home = host.home.clone();
    host.access(session, move |v, _| v.git(&home, &action, args))
        .await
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
            shared::qd_eval,
            harmony_system,
            chat_archive,
            crate::word::preview_word,
            docx_commit,
            export_docx,
            storage_guard::patch_settings_json,
            note_recovery::write_note_draft,
            note_recovery::finish_note_draft,
            note_recovery::list_note_drafts,
            note_recovery::read_note_draft,
            note_recovery::forget_note_draft,
            save_note_if_current,
            vault_files,
            local_git,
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
