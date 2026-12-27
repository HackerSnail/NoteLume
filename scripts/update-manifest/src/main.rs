//! 只读构建产物和应用公钥。四个目标全部通过才写出 latest.json。
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::{env, fs};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const ARTIFACTS: &str = "artifacts";

struct Target {
    key: &'static str,
    package_dir: &'static str,
    signature_dir: &'static str,
    name: String,
}

fn targets(version: &str) -> [Target; 4] {
    let mac = |key, dir, arch| Target {
        key,
        package_dir: dir,
        signature_dir: dir,
        name: format!("NoteLume_{arch}.app.tar.gz"),
    };
    [
        Target {
            key: "windows-x86_64",
            package_dir: "NoteLume-Windows",
            signature_dir: "NoteLume-Windows-updater",
            name: format!("NoteLume_{version}_x64-setup.exe"),
        },
        Target {
            key: "linux-x86_64",
            package_dir: "NoteLume-Linux-AppImage",
            signature_dir: "NoteLume-Linux-updater",
            name: format!("NoteLume_{version}_amd64.AppImage"),
        },
        mac("darwin-aarch64", "NoteLume-macOS-ARM64-updater", "aarch64"),
        mac("darwin-x86_64", "NoteLume-macOS-Intel-updater", "x64"),
    ]
}

// GitHub Release 在同一层按文件名收附件。跨目录的重名也会导致歧义。
fn collect(dir: &Path, files: &mut BTreeMap<String, PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            collect(&entry.path(), files)?;
        } else if kind.is_file() {
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "非 UTF-8 文件名")?;
            let key = name.to_ascii_lowercase();
            if key == "latest.json" || files.insert(key, entry.path()).is_some() {
                return Err(format!("发行附件重名或占用清单文件名 {name}").into());
            }
        } else {
            return Err("发行附件不能是链接或特殊文件".into());
        }
    }
    Ok(())
}

fn decode(text: &str) -> Result<String> {
    Ok(String::from_utf8(STANDARD.decode(text)?)?)
}

fn verify(key: &PublicKey, data: &[u8], text: &str, name: &str, version: &str) -> Result<()> {
    if data.is_empty() || text.is_empty() {
        return Err("包或签名为空".into());
    }
    let signature = Signature::decode(&decode(text)?)?;
    key.verify(data, &signature, true)?;
    // 验证签名后才读 Tauri CLI 写入的受信字段。重命名归档或混用旧版本都要报错。
    for (prefix, expected) in [("file:", name), ("version:", version)] {
        let mut values = signature
            .trusted_comment()
            .split('\t')
            .filter_map(|s| s.strip_prefix(prefix));
        if values.next() != Some(expected) || values.next().is_some() {
            return Err(format!("签名字段 {prefix} 缺失、重复或不匹配").into());
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let config: Value = serde_json::from_slice(&fs::read("src-tauri/tauri.conf.json")?)?;
    let version = config["version"].as_str().ok_or("缺少应用版本")?;
    semver::Version::parse(version)?;
    let tag = env::var("GITHUB_REF_NAME")?;
    if tag != format!("v{version}") {
        return Err(format!("标签必须与应用版本 v{version} 一致").into());
    }
    let repo = env::var("GITHUB_REPOSITORY")?;
    let parts: Vec<_> = repo.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|s| {
            matches!(*s, "" | "." | "..")
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err("仓库名无效".into());
    }

    let root = Path::new(ARTIFACTS);
    if !root.symlink_metadata()?.is_dir() || Path::new("latest.json").try_exists()? {
        return Err("应使用独立的 artifacts 目录，且工作目录不能已有 latest.json".into());
    }
    let mut files = BTreeMap::new();
    collect(root, &mut files)?;
    if files.is_empty() {
        return Err("未收集到发行附件".into());
    }
    // 签名作业只传开关。汇总作业不读取私钥，也不能把意外丢失的所有签名当成未配置密钥。
    match env::var("UPDATER_SIGNING")?.as_str() {
        "disabled" if !files.keys().any(|n| n.ends_with(".sig")) => {
            println!("::warning::未配置更新签名，仅生成手动下载草稿，不提供 latest.json");
            return Ok(());
        }
        "enabled" => {}
        _ => return Err("签名作业状态缺失或与附件不一致".into()),
    }

    let targets = targets(version);
    let mut allowed = BTreeSet::new();
    for t in &targets {
        allowed.insert(t.name.to_ascii_lowercase());
        allowed.insert(format!("{}.sig", t.name.to_ascii_lowercase()));
    }
    for (name, path) in &files {
        let in_group = targets.iter().any(|t| {
            path.starts_with(root.join(t.package_dir))
                || path.starts_with(root.join(t.signature_dir))
        });
        let updater_asset = [".sig", ".exe", ".appimage", ".app.tar.gz"]
            .iter()
            .any(|s| name.ends_with(s));
        if (in_group || updater_asset) && !allowed.contains(name) {
            return Err(format!("出现额外或错误架构的更新附件 {name}").into());
        }
    }

    let key = PublicKey::decode(&decode(
        config["plugins"]["updater"]["pubkey"]
            .as_str()
            .ok_or("缺少更新公钥")?,
    )?)?;
    let asset = |dir: &str, name: &str| -> Result<&PathBuf> {
        files
            .get(&name.to_ascii_lowercase())
            .filter(|p| p.starts_with(root.join(dir)) && p.file_name() == Some(name.as_ref()))
            .ok_or_else(|| format!("{dir} 缺少指定附件 {name}").into())
    };
    let mut platforms = serde_json::Map::new();
    for t in targets {
        let name = t.name;
        let sig_name = format!("{name}.sig");
        let bytes = fs::read(asset(t.package_dir, &name)?)?;
        let text = fs::read_to_string(asset(t.signature_dir, &sig_name)?)?;
        let signature = text.trim();
        verify(&key, &bytes, signature, &name, version)
            .map_err(|e| format!("{} 验签失败，{e}", t.key))?;
        println!(
            "{} {} {} bytes sha256={:x} {}",
            t.key,
            name,
            bytes.len(),
            Sha256::digest(&bytes),
            sig_name
        );
        platforms.insert(
            t.key.to_string(),
            json!({
                "url": format!("https://github.com/{repo}/releases/download/{tag}/{name}"),
                "signature": signature
            }),
        );
    }
    let manifest =
        serde_json::to_vec_pretty(&json!({ "version": version, "platforms": platforms }))?;
    fs::File::create_new("latest.json")?.write_all(&manifest)?;
    Ok(())
}
