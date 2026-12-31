//! The package installer is the only path that may request an atoms download.
//! The evaluator reads one immutable record by exact name and version.
use super::*;
use serde_json::Value;

const MANIFEST_LIMIT: usize = 32 * 1024;
const SOURCE_LIMIT: usize = 512 * 1024;
const REGISTRY: &str = "https://raw.githubusercontent.com/quarkdown-labs/atoms/main";

fn component(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with('.')
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

#[derive(Debug, PartialEq)]
pub struct Reference {
    pub name: String,
    pub version: Option<String>,
}

impl Reference {
    pub fn parse(raw: &str) -> Result<Self> {
        let body = raw.trim().strip_prefix("@atoms/").ok_or("qd_reference")?;
        let (name, version) = body
            .split_once(':')
            .map_or((body, None), |(n, v)| (n, Some(v)));
        if !component(name) || version.is_some_and(|v| !component(v)) {
            return Err("qd_reference");
        }
        Ok(Self {
            name: name.into(),
            version: version.map(str::to_owned),
        })
    }

    pub fn listing(&self) -> String {
        format!(
            "https://api.github.com/repos/quarkdown-labs/atoms/contents/{}",
            self.name
        )
    }

    pub fn resolve(&self, list: &str) -> Result<String> {
        if let Some(version) = &self.version {
            return Ok(version.clone());
        }
        if list.len() > SOURCE_LIMIT {
            return Err("too_large");
        }
        let entries: Vec<Value> = serde_json::from_str(list).map_err(|_| "qd_manifest")?;
        entries
            .iter()
            .filter(|e| e["type"] == "dir")
            .filter_map(|e| e["name"].as_str())
            .filter(|v| component(v))
            .max_by(|a, b| version_cmp(a, b))
            .map(str::to_owned)
            .ok_or("qd_missing")
    }

    pub fn base(&self, directory: &str) -> Result<String> {
        if !component(directory) {
            return Err("qd_reference");
        }
        Ok(format!("{REGISTRY}/{}/{directory}/", self.name))
    }
}

fn version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    for (x, y) in a.split('.').zip(b.split('.')) {
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(m), Ok(n)) => m.cmp(&n),
            _ => x.cmp(y),
        };
        if !ord.is_eq() {
            return ord;
        }
    }
    a.matches('.').count().cmp(&b.matches('.').count())
}

pub struct Manifest {
    pub version: String,
    pub entry: String,
}

impl Manifest {
    pub fn parse(raw: &str) -> Result<Self> {
        if raw.len() > MANIFEST_LIMIT || raw.contains('\0') {
            return Err("qd_manifest");
        }
        let entry = crate::qd::ecosystem::parse_atom_entrypoint(raw).map_err(|_| "qd_manifest")?;
        let entry = entry.strip_prefix("./").unwrap_or(&entry).to_owned();
        let version = crate::qd::ecosystem::parse_atom_version(raw).map_err(|_| "qd_manifest")?;
        if !component(&version)
            || entry.len() > 512
            || entry.split('/').count() > 8
            || !entry.split('/').all(component)
            || !entry.to_lowercase().ends_with(".qd")
        {
            return Err("qd_manifest");
        }
        Ok(Self { entry, version })
    }
}

fn key(name: &str, version: &str) -> Result<String> {
    if !component(name) || !component(version) {
        return Err("qd_reference");
    }
    Ok(format!(
        "qd-atom-{}.qd",
        digest(format!("{name}\0{version}").as_bytes())
    ))
}

fn validate_source(source: &[u8]) -> Result<()> {
    if source.is_empty() || source.len() > SOURCE_LIMIT {
        return Err("too_large");
    }
    if source.contains(&0) {
        return Err("encoding");
    }
    let text = std::str::from_utf8(source).map_err(|_| "encoding")?.trim();
    if text.is_empty() || text.starts_with("<!DOCTYPE") || text.starts_with("<html") {
        return Err("qd_manifest");
    }
    Ok(())
}

pub fn install(private: &Dir, name: &str, version: &str, source: &[u8]) -> Result<String> {
    validate_source(source)?;
    let leaf = key(name, version)?;
    match read_limited(private, &leaf, SOURCE_LIMIT) {
        Ok(existing) if existing == source => (),
        Ok(_) => return Err("qd_changed"),
        Err("not_found") => Stage::prepare(private, source)?.commit(&leaf, true)?,
        Err(e) => return Err(e),
    }
    if read_limited(private, &leaf, SOURCE_LIMIT)? != source {
        return Err("uncertain");
    }
    Ok(format!("@atoms/{name}:{version}"))
}

pub fn load(private: &Dir, name: &str, version: &str) -> Result<String> {
    let bytes = read_limited(private, &key(name, version)?, SOURCE_LIMIT)?;
    validate_source(&bytes)?;
    String::from_utf8(bytes).map_err(|_| "encoding")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_paths_only_use_constrained_names_and_numeric_version_order() {
        let pkg = Reference::parse("@atoms/cowsay").unwrap();
        assert_eq!(
            pkg.listing(),
            "https://api.github.com/repos/quarkdown-labs/atoms/contents/cowsay"
        );
        let v = pkg
            .resolve(
                r#"[{"type":"dir","name":"1.9"},{"type":"dir","name":"1.10.0"},
            {"type":"file","name":"9.3"},{"type":"dir","name":"999/../fake"}]"#,
            )
            .unwrap();
        assert_eq!(v, "1.10.0");
        assert_eq!(pkg.base(&v).unwrap(), format!("{REGISTRY}/cowsay/1.10.0/"));
        assert_eq!(
            Reference::parse("@atoms/demo:1.0")
                .unwrap()
                .resolve("")
                .unwrap(),
            "1.0"
        );
        for bad in [
            "@other/demo:1",
            "@atoms//",
            "@atoms/...:1",
            "@atoms/x:",
            "@atoms/x:.",
            "@atoms/x:1?device=x",
            "@atoms/x:a/entry",
            "@atoms/x:../foo",
            "@atoms/x:%2e",
            "@atoms/x#att",
        ] {
            assert_eq!(Reference::parse(bad), Err("qd_reference"));
        }
        let manifest =
            |entry: &str| format!("[atom]\nversion = \"1.0.1\"\nentrypoint = \"{entry}\"\n");
        let m = Manifest::parse(&manifest("./source/lib.qd")).unwrap();
        assert_eq!(m.entry, "source/lib.qd");
        assert_eq!(m.version, "1.0.1");
        for entry in [
            "/file.qd",
            "../bad.qd",
            "x/../secret.qd",
            "1\\x.qd",
            "https://other.test/a.qd",
            "x#y.qd",
            "x/%2f.qd",
            ".hidden.qd",
            "entry.js",
        ] {
            assert!(Manifest::parse(&manifest(entry)).is_err());
        }
    }
}
