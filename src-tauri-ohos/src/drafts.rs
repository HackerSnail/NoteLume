//! A draft is private to a vault and a relative path. Only its first line is
//! needed for the file tree, including drafts whose original was moved or lost.
use super::*;
use std::io::{BufRead, BufReader};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Draft {
    pub base: String,
    pub text: String,
}

#[derive(Serialize, Debug)]
pub struct StoredDraft {
    #[serde(flatten)]
    pub data: Draft,
    pub revision: String,
}

fn valid_base(base: &str) -> bool {
    base.len() == 64 && base.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Vault {
    fn draft_dir(&self, private: &Dir) -> Result<Dir> {
        let folder = format!("drafts-{}", self.session.vault_id);
        match private.create_dir(&folder) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(io_error(error)),
        }
        private.open_dir_nofollow(folder).map_err(io_error)
    }

    fn draft_name(&self, rel: &str) -> Result<String> {
        Ok(format!("{}.draft", self.key(rel)?))
    }

    pub fn list_drafts(&self, private: &Dir) -> Result<Vec<String>> {
        let dir = self.draft_dir(private)?;
        let mut paths = Vec::new();
        for entry in dir.entries().map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || !name.ends_with(".draft") {
                continue;
            }
            let file = open_regular(&dir, &name)?;
            let mut first = String::new();
            BufReader::new(file.take(4097))
                .read_line(&mut first)
                .map_err(io_error)?;
            let rel = first.strip_suffix('\n').ok_or("storage")?;
            if self.draft_name(rel)? != name {
                return Err("storage");
            }
            paths.push(rel.to_owned());
            if paths.len() > MAX_ENTRIES {
                return Err("too_large");
            }
        }
        paths.sort();
        Ok(paths)
    }

    pub fn read_draft(&self, private: &Dir, rel: &str) -> Result<Option<StoredDraft>> {
        let name = self.draft_name(rel)?;
        let bytes = match read_limited(&self.draft_dir(private)?, &name, MAX_NOTE + 4096 + 66) {
            Ok(bytes) => bytes,
            Err("not_found") => return Ok(None),
            Err(e) => return Err(e),
        };
        let record = std::str::from_utf8(&bytes).map_err(|_| "storage")?;
        let mut fields = record.splitn(3, '\n');
        if fields.next() != Some(rel) {
            return Err("storage");
        }
        let base = fields.next().filter(|s| valid_base(s)).ok_or("storage")?;
        let text = fields
            .next()
            .filter(|s| s.len() <= MAX_NOTE)
            .ok_or("storage")?;
        Ok(Some(StoredDraft {
            data: Draft {
                base: base.to_owned(),
                text: text.to_owned(),
            },
            revision: digest(&bytes),
        }))
    }

    // Called under the same native gate as file saves and workspace switches.
    // An old editor cannot erase or overwrite a more recent recovery snapshot.
    pub fn update_draft(
        &self,
        private: &Dir,
        rel: &str,
        expected: Option<&str>,
        draft: Option<Draft>,
    ) -> Result<Option<String>> {
        let name = self.draft_name(rel)?;
        let dir = self.draft_dir(private)?;
        let current = self.read_draft(private, rel)?;
        if current.as_ref().map(|d| d.revision.as_str()) != expected {
            return Err("draft_conflict");
        }
        if let Some(next) = draft {
            if !valid_base(&next.base) {
                return Err("storage");
            }
            if next.text.len() > MAX_NOTE {
                return Err("too_large");
            }
            let record = format!("{rel}\n{}\n{}", next.base, next.text);
            store_private(&dir, &name, record.as_bytes())?;
            Ok(Some(digest(record.as_bytes())))
        } else {
            if current.is_some() {
                dir.remove_file(name).map_err(io_error)?;
            }
            Ok(None)
        }
    }
}
