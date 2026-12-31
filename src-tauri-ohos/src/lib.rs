mod ai;
mod clip_inbox;
mod vault;

// Keep the desktop implementations of leases, the operation journal, recovery
// tokens, settings merging, snapshots and parsing in sync on every Git pull.
// Commands taking an arbitrary desktop root are NEVER registered in the HAP.
#[path = "../../src-tauri/src/mdparse.rs"]
mod mdparse;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/note_history.rs"]
#[allow(dead_code)]
mod note_history;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/note_recovery.rs"]
mod note_recovery;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/note_storage.rs"]
#[allow(dead_code)]
mod note_storage;
#[cfg(any(target_env = "ohos", test))]
#[path = "../../src-tauri/src/qd/mod.rs"]
mod qd;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/storage_guard.rs"]
#[allow(dead_code)]
mod storage_guard;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/ui_lang.rs"]
#[allow(dead_code)]
mod ui_lang;

#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/docx_export.rs"]
mod docx_export;
#[cfg(target_env = "ohos")]
#[path = "../../src-tauri/src/docx_import.rs"]
#[allow(dead_code)]
mod docx_import;
#[cfg(target_env = "ohos")]
mod shared;
#[cfg(target_env = "ohos")]
mod word;
#[cfg(target_env = "ohos")]
use shared::{
    atomic_write, b64_decode, b64_encode, ensure_inside_root, is_md, settings_path, vault_join,
};

#[cfg(target_env = "ohos")]
mod app;
