//! Adapters required by the shared desktop modules. Only application-private
//! files are passed to them. The active user directory stays a cap_std handle.
use crate::{note_storage, ui_msg};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tauri::Manager;

pub fn b64_encode(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

pub fn b64_decode(data: &str) -> Result<Vec<u8>, String> {
    STANDARD.decode(data).map_err(|_| "encoding".to_owned())
}

// Required by the desktop import helper. Never exposed as a command here.
pub fn vault_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.contains(['\\', ':']) || rel.split('/').any(|s| s.is_empty() || s.starts_with('.')) {
        return Err(ui_msg!("badFilePath"));
    }
    Ok(root.join(rel))
}

pub fn is_md(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

pub fn ensure_inside_root(root: &Path, target: &Path) -> Result<PathBuf, String> {
    let resolved = fs::canonicalize(target).map_err(|_| ui_msg!("badFilePath"))?;
    if !resolved.starts_with(root) {
        return Err(ui_msg!("pathOutsideVault"));
    }
    Ok(resolved)
}

pub fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = app.path().app_local_data_dir().map_err(|_| "storage")?;
    Ok(path.join("settings.json"))
}

pub fn atomic_write<F>(target: &Path, write_tmp: F) -> io::Result<()>
where
    F: FnOnce(&Path) -> io::Result<()>,
{
    let staged = target.with_extension(format!("{}.tmp", note_storage::unique_id()));
    let result = write_tmp(&staged)
        .and_then(|()| fs::File::options().write(true).open(&staged)?.sync_all())
        .and_then(|()| fs::rename(&staged, target));
    if result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    result
}

#[tauri::command(async)]
pub fn read_settings_json(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    crate::storage_guard::read_settings(&settings_path(&app)?)
}

#[tauri::command]
pub fn set_ui_lang(lang: String) {
    crate::ui_lang::set_lang(&lang);
}

#[tauri::command(async)]
pub fn md_to_pm_json(md: String) -> serde_json::Value {
    crate::mdparse::md_to_pm_json(&md)
}

#[tauri::command(async)]
pub fn qd_eval(md: String) -> serde_json::Value {
    // External file I/O is disabled. Never let a note supply a system path.
    let blocks = crate::qd::parser::parse_document(&md);
    let (expanded, diags) = crate::qd::eval::eval_document_with(
        &blocks,
        crate::qd::stdlib::builtins(),
        None,
        None,
        None,
    );
    let diagnostics: Vec<_> = diags
        .into_iter()
        .map(|d| serde_json::json!({"line": d.line, "message": d.message}))
        .collect();
    serde_json::json!({"expanded": expanded, "diagnostics": diagnostics})
}
