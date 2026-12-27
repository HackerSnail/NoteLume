//! Wire-compatible with note-session.js. The caller never supplies a native root.
use super::*;

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Update,
    Replace,
    Recreate,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteWrite {
    pub path: String,
    pub mode: Mode,
    root_id: String,
    operation_id: String,
    expected: Option<String>,
    content: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum NoteResult {
    Saved { revision: String },
    Conflict { current: Option<String> },
    Uncertain,
}

impl Vault {
    // A separate lock survives replacement of the document itself. The same
    // bucket is used for both the daily note and an ordinary editor tab.
    pub(super) fn lock(&self, private: &Dir, rel: &str) -> Result<std::fs::File> {
        let key = digest(format!("{}\0{rel}", self.session.vault_id).as_bytes());
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create(true)
            .follow(FollowSymlinks::No);
        let file = private
            .open_with(format!("write-{}.lock", &key[..2]), &options)
            .map_err(io_error)?
            .into_std();
        file.try_lock().map_err(|_| "busy")?;
        Ok(file)
    }

    pub fn conditional_save(
        &self,
        private: &Dir,
        args: &NoteWrite,
        backup: impl FnOnce(&str) -> Result<()>,
    ) -> Result<NoteResult> {
        validate(&args.path)?;
        if self.session.vault_id != args.root_id {
            return Err("stale");
        }
        if args.operation_id.len() != 32
            || !args.operation_id.bytes().all(|b| b.is_ascii_hexdigit())
            || (args.mode == Mode::Recreate) != args.expected.is_none()
        {
            return Err("operation");
        }
        if args.content.len() > MAX_NOTE {
            return Err("too_large");
        }
        let _guard = self.lock(private, &args.path)?;
        let current = || match self.read(&args.path) {
            Ok(file) => Ok(Some(file)),
            Err("not_found") => Ok(None),
            Err(err) => Err(err),
        };
        let before = current()?;
        if let Some(ref file) = before {
            if args.expected.is_some() && file.text == args.content {
                return Ok(NoteResult::Saved {
                    revision: file.disk_version.clone(),
                });
            }
        }
        let revision = before.as_ref().map(|file| file.disk_version.clone());
        if revision != args.expected {
            return Ok(NoteResult::Conflict { current: revision });
        }
        if let Some(file) = before {
            backup(&file.text)?;
        } else if let Some((parents, _)) = args.path.rsplit_once('/') {
            self.make_dir(parents)?;
        }
        let save = Save {
            rel: args.path.clone(),
            text: args.content.clone(),
            expected_disk_version: args.expected.clone(),
            edit_version: 0,
        };
        match self.save(private, &save) {
            Ok(saved) => Ok(NoteResult::Saved {
                revision: saved.disk_version,
            }),
            Err("exists" | "conflict" | "not_found") => Ok(NoteResult::Conflict {
                current: current()?.map(|file| file.disk_version),
            }),
            Err("uncertain") => Ok(NoteResult::Uncertain),
            Err(err) => Err(err),
        }
    }
}
