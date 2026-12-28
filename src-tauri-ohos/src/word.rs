use crate::vault::{Request, Result, Save, Vault, MAX_NOTE};
use crate::{b64_decode, b64_encode, docx_export, docx_import, note_storage, vault};
use cap_std::fs::Dir;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

// Only bytes from a Picker, FileOpen grant or DOM File reach the shared converter.
// A path supplied in an IPC payload must never fall through to its desktop reader.
#[tauri::command(async)]
pub fn preview_word(
    mut args: docx_import::DocxPreviewArgs,
) -> std::result::Result<docx_import::DocxPreview, String> {
    let data = args
        .src_b64
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or("empty document")?;
    if data.len() > 45 * 1024 * 1024 {
        return Err("Document exceeds 32 MB".into());
    }
    args.src_path.clear();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(b64_decode(data)?))
        .map_err(|_| "Invalid document")?;
    let mut total = 0u64;
    if archive.len() > 8192 {
        return Err("Too many document parts".into());
    }
    for i in 0..archive.len() {
        let part = archive
            .by_index_raw(i)
            .map_err(|_| "Invalid document part")?;
        total = total.saturating_add(part.size());
        if total > 128 * 1024 * 1024 {
            return Err("Document too large".into());
        }
    }
    drop(archive);
    docx_import::docx_preview(args)
}

pub fn commit(v: &Vault, private: &Dir, args: docx_import::DocxCommitArgs) -> Result<Value> {
    let mut rel = args.doc_rel;
    vault::validate(&rel)?;
    if let Some(title) = args.new_title.as_deref().filter(|s| !s.trim().is_empty()) {
        let prefix = rel
            .rsplit_once('/')
            .map(|(dir, _)| format!("{dir}/"))
            .unwrap_or_default();
        rel = format!("{prefix}{}.md", docx_import::slugify(title));
        vault::validate(&rel)?;
    }
    if args.md.len() > MAX_NOTE {
        return Err("too_large");
    }
    if let Some((folder, _)) = rel.rsplit_once('/') {
        v.make_dir(folder)?;
    }
    let mut index = args.dedup_index;
    let mut reused = Vec::new();
    let mut written = Vec::new();
    for image in args.images {
        let bytes = b64_decode(&image.data_b64).map_err(|_| "encoding")?;
        if vault::digest(&bytes) != image.sha256 {
            return Err("encoding");
        }
        let path = index.get(&image.sha256).unwrap_or(&image.planned_rel);
        if !v.is_image_path(path) {
            return Err("escape");
        }
        let old = v.files(
            private,
            Request::ReadImage {
                path: path.to_owned(),
            },
        );
        match old {
            Ok(uri)
                if uri.as_str().and_then(|s| s.split_once(',')).map(|(_, s)| s)
                    == Some(&image.data_b64) =>
            {
                reused.push(path.clone())
            }
            Ok(_) => return Err("exists"),
            Err("not_found") => {
                let dest = v.import(path, &image.data_b64)?;
                if dest != *path {
                    return Err("exists");
                }
                written.push(dest);
            }
            Err(e) => return Err(e),
        }
        index.insert(image.sha256, path.clone());
    }
    for i in 1..1000 {
        let dest = if i == 1 {
            rel.clone()
        } else {
            format!("{}-{i}.md", rel.rsplit_once('.').ok_or("escape")?.0)
        };
        match v.save(
            private,
            &Save {
                rel: dest.clone(),
                text: args.md.clone(),
                expected_disk_version: None,
                edit_version: 0,
            },
        ) {
            Ok(_) => {
                return Ok(
                    json!({"docRel":dest,"writtenImages":written,"reusedImages":reused,"updatedIndex":index}),
                )
            }
            Err("exists") => continue,
            Err(e) => return Err(e),
        }
    }
    Err("exists")
}

// Export uses a fresh, private staging directory containing only explicitly
// referenced, authorized images. No raw vault URI or arbitrary output path.
struct ExportDir(PathBuf);
impl Drop for ExportDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn export(v: &Vault, private: &Dir, home: &Path, ir: Value) -> Result<Value> {
    fn visit(v: &Vault, private: &Dir, dir: &Path, item: &Value, size: &mut usize) -> Result<()> {
        if let Some(rel) = item
            .get("image")
            .and_then(|value| value.get("rel"))
            .and_then(Value::as_str)
        {
            if v.is_image_path(rel) {
                let dest = dir.join(rel);
                if !dest.exists() {
                    match v.files(private, Request::ReadImage { path: rel.into() }) {
                        Ok(uri) => {
                            let encoded = uri
                                .as_str()
                                .and_then(|s| s.split_once(','))
                                .ok_or("encoding")?
                                .1;
                            let bytes = b64_decode(encoded).map_err(|_| "encoding")?;
                            *size += bytes.len();
                            if *size > 64 * 1024 * 1024 {
                                return Err("too_large");
                            }
                            fs::create_dir_all(dest.parent().ok_or("escape")?).map_err(|_| "io")?;
                            fs::write(dest, bytes).map_err(|_| "io")?;
                        }
                        Err("not_found") => (),
                        Err(e) => return Err(e),
                    }
                }
            }
        }
        match item {
            Value::Array(a) => {
                for value in a {
                    visit(v, private, dir, value, size)?;
                }
            }
            Value::Object(o) => {
                for value in o.values() {
                    visit(v, private, dir, value, size)?;
                }
            }
            _ => (),
        }
        Ok(())
    }

    let path = home.join(format!("word-{}", note_storage::unique_id()));
    fs::create_dir(&path).map_err(|_| "io")?;
    let tmp = ExportDir(path);
    let images = tmp.0.join("images");
    fs::create_dir(&images).map_err(|_| "io")?;
    visit(v, private, &images, &ir, &mut 0)?;
    let output = tmp.0.join("document.docx");
    let result = docx_export::export_docx(docx_export::ExportDocxArgs {
        vault_root: images.to_str().ok_or("escape")?.to_string(),
        ir: serde_json::from_value(ir).map_err(|_| "encoding")?,
        out_path: output.to_str().ok_or("escape")?.to_string(),
    })
    .map_err(|_| "io")?;
    let bytes = fs::read(output).map_err(|_| "io")?;
    Ok(json!({"data":b64_encode(&bytes),"stats":result.stats,"warnings":result.warnings}))
}
