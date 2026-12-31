//! File operations are relative to a directory handle obtained after Picker + fileShare.
//! No command accepts an absolute path, a URI or an arbitrary file extension.
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, &'static str>;
#[path = "clip_write.rs"]
pub mod clip_write;
#[path = "conditional.rs"]
mod conditional;
#[path = "drafts.rs"]
mod drafts;
#[path = "export.rs"]
pub mod export;
#[path = "files.rs"]
mod files;
#[path = "git.rs"]
mod git;
#[path = "images.rs"]
pub mod images;
#[cfg(any(target_env = "ohos", test))]
pub use git::{
    remote::{Credentials, Plan},
    transport::{Exchange, Rpc},
};
#[path = "plugins.rs"]
mod plugins;
#[cfg(any(target_env = "ohos", test))]
#[path = "qd_inputs.rs"]
pub mod qd_inputs;
#[cfg(any(target_env = "ohos", test))]
#[path = "qd_packages.rs"]
pub mod qd_packages;
#[cfg(target_env = "ohos")]
pub use conditional::Mode;
pub use conditional::{NoteResult, NoteWrite};
#[cfg(target_env = "ohos")]
pub use files::Request;
#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
pub use drafts::Draft;
#[cfg(target_env = "ohos")]
pub use drafts::StoredDraft;
pub const MAX_NOTE: usize = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 48;

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn io_error(error: io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::NotFound => "not_found",
        io::ErrorKind::AlreadyExists => "exists",
        io::ErrorKind::PermissionDenied => "permission_lost",
        _ => "io",
    }
}

fn check_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn is_markdown(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md") || name.to_ascii_lowercase().ends_with(".markdown")
}

pub fn is_canvas_path(rel: &str) -> bool {
    files::kind(rel) == Ok("canvas")
}

pub fn validate(rel: &str) -> Result<()> {
    if rel.len() > 4096
        || !is_markdown(rel)
        || rel.split('/').count() > MAX_DEPTH + 1
        || !rel.split('/').all(check_name)
    {
        return Err("escape");
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub vault_id: String,
    pub generation: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub text: String,
    pub disk_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Save {
    pub rel: String,
    pub text: String,
    pub expected_disk_version: Option<String>,
    pub edit_version: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub disk_version: String,
    pub edit_version: u64,
}

pub struct Vault {
    pub session: Session,
    pub uri: String,
    pub name: String,
    root: Dir,
    // libgit2 requires a filesystem path. Never accept it from the WebView.
    location: Option<std::path::PathBuf>,
}

fn identity(file: &File) -> Result<(u64, u64)> {
    let info = file.metadata().map_err(io_error)?;
    Ok((info.dev(), info.ino()))
}

fn open_regular(parent: &Dir, leaf: &str) -> Result<File> {
    if !parent.symlink_metadata(leaf).map_err(io_error)?.is_file() {
        return Err("escape");
    }
    let mut opts = OpenOptions::new();
    opts.read(true).follow(FollowSymlinks::No);
    let file = parent.open_with(leaf, &opts).map_err(io_error)?;
    if !file.metadata().map_err(io_error)?.is_file() {
        return Err("escape");
    }
    Ok(file)
}

pub fn read_limited(parent: &Dir, leaf: &str, limit: usize) -> Result<Vec<u8>> {
    let file = open_regular(parent, leaf)?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() > limit {
        return Err("too_large");
    }
    Ok(bytes)
}

// Cleanup is only allowed when the file is still our own exclusive creation.
struct Stage<'a> {
    dir: &'a Dir,
    leaf: String,
    id: (u64, u64),
}

impl Drop for Stage<'_> {
    fn drop(&mut self) {
        if open_regular(self.dir, &self.leaf).and_then(|f| identity(&f)) == Ok(self.id) {
            let _ = self.dir.remove_file(&self.leaf);
        }
    }
}

impl<'a> Stage<'a> {
    // Some document providers have no renameat2(RENAME_NOREPLACE). Only a
    // previously absent file may use this path. The verified stage remains
    // intact until the new file has been flushed and read back. Never open an
    // existing target for writing or fall back to an overwriting rename.
    #[cfg(any(target_env = "ohos", test))]
    fn copy_exclusive(&self, leaf: &str) -> Result<()> {
        let mut source = open_regular(self.dir, &self.leaf)?;
        if identity(&source)? != self.id {
            return Err("conflict");
        }
        let mut options = OpenOptions::new();
        options
            .create_new(true)
            .write(true)
            .follow(FollowSymlinks::No);
        let mut out = self.dir.open_with(leaf, &options).map_err(io_error)?;
        let id = identity(&out)?;
        let expected = source.metadata().map_err(io_error)?.len();
        let result = io::copy(&mut source, &mut out).and_then(|count| {
            if count != expected {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            out.sync_all()
        });
        drop(out);
        if identity(&open_regular(self.dir, leaf)?)? != id {
            return Err("uncertain");
        }
        if result.is_err() {
            // Preserve unexpected external changes even to a new file.
            let limit = usize::try_from(expected).map_err(|_| "too_large")?;
            let original = read_limited(self.dir, &self.leaf, limit)?;
            let partial = read_limited(self.dir, leaf, limit)?;
            if original.starts_with(&partial) && identity(&open_regular(self.dir, leaf)?)? == id {
                self.dir.remove_file(leaf).map_err(|_| "uncertain")?;
                return Err("io");
            }
            return Err("uncertain");
        }
        let limit = usize::try_from(expected).map_err(|_| "too_large")?;
        if read_limited(self.dir, leaf, limit)? != read_limited(self.dir, &self.leaf, limit)? {
            return Err("uncertain");
        }
        Ok(())
    }

    fn prepare(dir: &'a Dir, bytes: &[u8]) -> Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "io")?
            .as_nanos();
        let mut opts = OpenOptions::new();
        opts.create_new(true).write(true).follow(FollowSymlinks::No);
        let leaf = format!(
            ".notelume-{:x}-{:x}.tmp",
            time,
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let mut file = dir.open_with(&leaf, &opts).map_err(io_error)?;
        let stage = Self {
            dir,
            id: identity(&file)?,
            leaf,
        };
        file.write_all(bytes).map_err(io_error)?;
        file.sync_all().map_err(io_error)?;
        drop(file);
        if read_limited(dir, &stage.leaf, bytes.len())? != bytes {
            return Err("io");
        }
        Ok(stage)
    }

    fn commit(self, leaf: &str, create: bool) -> Result<()> {
        if identity(&open_regular(self.dir, &self.leaf)?)? != self.id {
            return Err("conflict");
        }
        if create {
            // A create must never turn into an overwrite, even after the last version check.
            #[cfg(target_env = "ohos")]
            match rustix::fs::renameat_with(
                self.dir,
                self.leaf.as_str(),
                self.dir,
                leaf,
                rustix::fs::RenameFlags::NOREPLACE,
            ) {
                Ok(()) => (),
                Err(
                    rustix::io::Errno::INVAL
                    | rustix::io::Errno::NOSYS
                    | rustix::io::Errno::OPNOTSUPP,
                ) => self.copy_exclusive(leaf)?,
                Err(err) => return Err(io_error(err.into())),
            }
            #[cfg(not(target_env = "ohos"))]
            self.dir
                .hard_link(&self.leaf, self.dir, leaf)
                .map_err(io_error)?;
        } else {
            self.dir
                .rename(&self.leaf, self.dir, leaf)
                .map_err(io_error)?;
        }
        Ok(())
    }
}

// Only used with application-private, internally generated filenames.
pub fn store_private(dir: &Dir, leaf: &str, bytes: &[u8]) -> Result<()> {
    Stage::prepare(dir, bytes)?.commit(leaf, false)
}

impl Vault {
    pub fn scratch(private: &Dir, generation: u64) -> Result<Self> {
        match private.create_dir("scratch") {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(io_error(error)),
        }
        let root = private.open_dir_nofollow("scratch").map_err(io_error)?;
        Ok(Self {
            session: Session {
                vault_id: "scratch".into(),
                generation,
            },
            name: String::new(),
            uri: String::new(),
            root,
            location: None,
        })
    }

    pub fn is_scratch(&self) -> bool {
        self.session.vault_id == "scratch"
    }

    pub fn check_reconnect(&self, uri: Option<&str>, name: Option<&str>) -> Result<()> {
        if self.is_scratch() || Some(self.uri.as_str()) != uri || Some(self.name.as_str()) != name {
            return Err("wrong_vault");
        }
        Ok(())
    }

    pub fn open(uri: String, name: String, path: &Path, generation: u64) -> Result<Self> {
        if !path.is_absolute() || path.parent().is_none() || !uri.starts_with("file://") {
            return Err("unsupported");
        }
        if !path.symlink_metadata().map_err(io_error)?.is_dir() {
            return Err("escape");
        }
        let root = Dir::open_ambient_dir(path, cap_std::ambient_authority()).map_err(io_error)?;
        root.entries().map_err(io_error)?;
        drop(Stage::prepare(&root, b"NoteLume")?);
        let session = Session {
            vault_id: digest(uri.as_bytes()),
            generation,
        };
        Ok(Self {
            uri,
            name,
            session,
            root,
            location: Some(path.to_owned()),
        })
    }

    pub fn authorize(&self, token: &Session) -> Result<()> {
        if token != &self.session {
            return Err("stale");
        }
        Ok(())
    }

    fn parent<'a>(&self, rel: &'a str) -> Result<(Dir, &'a str)> {
        validate(rel)?;
        let mut dir = self.root.try_clone().map_err(io_error)?;
        let mut parts = rel.split('/');
        let name = parts.next_back().ok_or("escape")?;
        for part in parts {
            if !dir.symlink_metadata(part).map_err(io_error)?.is_dir() {
                return Err("escape");
            }
            dir = dir.open_dir_nofollow(part).map_err(io_error)?;
        }
        Ok((dir, name))
    }

    pub fn scan(&self) -> Result<Vec<String>> {
        let mut files = Vec::new();
        // Keep one directory handle per level, even in a large flat notebook.
        self.scan_dir(&self.root, "", 0, &mut files, &mut 0)?;
        files.sort();
        Ok(files)
    }

    fn scan_dir(
        &self,
        dir: &Dir,
        prefix: &str,
        depth: usize,
        files: &mut Vec<String>,
        count: &mut usize,
    ) -> Result<()> {
        for entry in dir.entries().map_err(io_error)? {
            *count += 1;
            if *count > MAX_ENTRIES {
                return Err("too_large");
            }
            let entry = entry.map_err(io_error)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !check_name(&name) {
                continue;
            }
            let kind = entry.file_type().map_err(io_error)?;
            let rel = format!("{prefix}{name}");
            if kind.is_dir() {
                if depth == MAX_DEPTH {
                    return Err("too_large");
                }
                let child = dir.open_dir_nofollow(name).map_err(io_error)?;
                self.scan_dir(&child, &format!("{rel}/"), depth + 1, files, count)?;
            } else if kind.is_file() && validate(&rel).is_ok() {
                files.push(rel);
            }
        }
        Ok(())
    }

    pub fn read(&self, rel: &str) -> Result<Note> {
        let (dir, leaf) = self.parent(rel)?;
        let bytes = read_limited(&dir, leaf, MAX_NOTE)?;
        let disk_version = digest(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| "encoding")?;
        Ok(Note { text, disk_version })
    }

    pub fn save(&self, private: &Dir, input: &Save) -> Result<Saved> {
        self.save_checked(private, input, || Ok(()))
    }

    fn save_checked(
        &self,
        private: &Dir,
        input: &Save,
        before_commit: impl FnOnce() -> Result<()>,
    ) -> Result<Saved> {
        if input.text.len() > MAX_NOTE {
            return Err("too_large");
        }
        let (dir, leaf) = self.parent(&input.rel)?;
        let new = input.expected_disk_version.is_none();
        let stage = Stage::prepare(&dir, input.text.as_bytes())?;
        let check = || match (
            read_limited(&dir, leaf, MAX_NOTE),
            &input.expected_disk_version,
        ) {
            (Ok(bytes), Some(expected)) if &digest(&bytes) == expected => Ok(Some(bytes)),
            (Err("not_found"), None) => Ok(None),
            (Ok(_), None) => Err("exists"),
            (Ok(_), Some(_)) | (Err("not_found"), Some(_)) => Err("conflict"),
            (Err(e), _) => Err(e),
        };
        if let Some(original) = check()? {
            // Keep the last verified original in the sandbox, independent of the editable draft.
            let key = self.key(&input.rel)?;
            store_private(private, &format!("{key}.bak"), &original)?;
        }
        before_commit()?;
        let (current, _) = self.parent(&input.rel)?;
        let a = dir.dir_metadata().map_err(io_error)?;
        let b = current.dir_metadata().map_err(io_error)?;
        if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
            return Err("conflict");
        }
        check()?;
        stage.commit(leaf, new)?;
        let disk_version = digest(input.text.as_bytes());
        if !self
            .read(&input.rel)
            .is_ok_and(|after| after.disk_version == disk_version)
        {
            return Err("uncertain");
        }
        Ok(Saved {
            disk_version,
            edit_version: input.edit_version,
        })
    }

    pub fn key(&self, rel: &str) -> Result<String> {
        validate(rel)?;
        Ok(digest(
            format!("{}\0{rel}", self.session.vault_id).as_bytes(),
        ))
    }
}
