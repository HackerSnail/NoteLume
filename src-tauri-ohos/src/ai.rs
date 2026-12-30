//! Resolve AI endpoints and asset references in the host. No unrestricted
//! HTTP proxy, custom headers, key read command, or configurable TLS exceptions.
use crate::vault::{digest, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use url::Url;

const REFERENCE: &str = "nlkey:";
const BODY_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Store {
        host: String,
        key: String,
    },
    Forget {
        host: String,
        token: String,
    },
    Start {
        id: String,
        base_url: String,
        api_key: Option<String>,
        body: Option<Value>,
    },
    OllamaProbe {
        id: String,
    },
    OllamaPull {
        id: String,
        model: String,
    },
    Read {
        id: String,
    },
    Cancel {
        id: String,
    },
}

fn endpoint(raw: &str, chat: bool) -> Result<(String, String)> {
    let raw = raw.trim();
    if raw.len() > 300
        || raw.contains(['\\', '?', '#'])
        || raw.chars().any(char::is_control)
        || !(raw.starts_with("https://") || raw.starts_with("http://"))
    {
        return Err("ai_url");
    }
    let url = Url::parse(raw).map_err(|_| "ai_url")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !url.has_host()
        || !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("ai_url");
    }
    let host = url[url::Position::BeforeHost..url::Position::AfterPort].to_owned();
    let mut base = url.as_str().trim_end_matches('/');
    for suffix in ["/chat/completions", "/models"] {
        if let Some(parent) = base.strip_suffix(suffix) {
            base = parent.trim_end_matches('/');
            break;
        }
    }
    Ok((
        format!(
            "{}/{}",
            base,
            if chat { "chat/completions" } else { "models" }
        ),
        host,
    ))
}

pub fn is_reference(token: &str) -> bool {
    token
        .strip_prefix(REFERENCE)
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
}

fn alias(host: &str, token: &str) -> Result<String> {
    if !is_reference(token)
        || host.len() > 300
        || host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_:[]".contains(&b))
    {
        return Err("ai_key");
    }
    Ok(digest(
        format!("notelume.ai.v1\0{host}\0{token}").as_bytes(),
    ))
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 300 && key.bytes().all(|b| b.is_ascii_graphic())
}

fn stream_id(id: &str, generation: u64) -> Result<String> {
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("operation");
    }
    Ok(format!("{generation}-{id}"))
}

impl Request {
    pub fn needs_access(&self) -> bool {
        matches!(
            self,
            Self::Start { .. } | Self::OllamaProbe { .. } | Self::OllamaPull { .. }
        )
    }

    pub fn prepare(self, generation: u64, unique: &str) -> Result<(&'static str, Value)> {
        Ok(match self {
            Self::Store { host, key } => {
                if !valid_key(&key) || key.starts_with(REFERENCE) {
                    return Err("ai_key");
                }
                let token = format!("{REFERENCE}{}", digest(unique.as_bytes()));
                (
                    "aiStore",
                    json!({"alias":alias(&host, &token)?, "token":token, "key":key}),
                )
            }
            Self::Forget { host, token } => ("aiForget", json!({"alias":alias(&host, &token)?})),
            Self::Read { id } => ("aiRead", json!({"id":stream_id(&id, generation)?})),
            Self::Cancel { id } => ("aiCancel", json!({"id":stream_id(&id, generation)?})),
            // The local runner owns the model store. Never forward settings,
            // credentials, note contents or a user-supplied URL to these APIs.
            Self::OllamaProbe { id } => (
                "aiStart",
                json!({"id":stream_id(&id, generation)?, "url":"http://127.0.0.1:11434/api/tags"}),
            ),
            Self::OllamaPull { id, model } => {
                if model != "qwen3:1.7b" {
                    return Err("operation");
                }
                let body = json!({"model":model,"stream":true}).to_string();
                (
                    "aiStart",
                    json!({"id":stream_id(&id, generation)?, "url":"http://127.0.0.1:11434/api/pull", "body":body}),
                )
            }
            Self::Start {
                id,
                base_url,
                api_key,
                body,
            } => {
                let (url, host) = endpoint(&base_url, body.is_some())?;
                let mut data = json!({"id":stream_id(&id, generation)?, "url":url});
                if let Some(key) = api_key.filter(|k| !k.is_empty()) {
                    if key.starts_with(REFERENCE) {
                        data["alias"] = json!(alias(&host, &key)?);
                    } else if body.is_none() && valid_key(&key) {
                        // An explicit model-list test can precede Save.
                        data["key"] = json!(key);
                    } else {
                        return Err("ai_key");
                    }
                }
                if let Some(body) = body {
                    if !body["model"]
                        .as_str()
                        .is_some_and(|m| !m.trim().is_empty() && m.len() <= 480)
                        || !body["messages"]
                            .as_array()
                            .is_some_and(|messages| !messages.is_empty())
                        || body["stream"] != true
                        || !body.as_object().is_some_and(|object| {
                            object.keys().all(|k| {
                                matches!(
                                    k.as_str(),
                                    "model" | "messages" | "stream" | "tools" | "temperature"
                                )
                            })
                        })
                    {
                        return Err("operation");
                    }
                    let text = serde_json::to_string(&body).map_err(|_| "encoding")?;
                    if text.len() > BODY_LIMIT {
                        return Err("too_large");
                    }
                    data["body"] = Value::String(text);
                }
                ("aiStart", data)
            }
        })
    }
}

// Reject cleartext settings even if a WebView invokes the settings IPC directly.
pub fn settings_safe(changes: &[Value]) -> bool {
    fn key(value: &Value) -> bool {
        value
            .as_str()
            .is_some_and(|v| v.is_empty() || is_reference(v))
    }
    fn keys(value: &Value) -> bool {
        value.as_object().is_some_and(|map| map.values().all(key))
    }
    changes.iter().all(|change| {
        let Some(path) = change["path"].as_array() else {
            return false;
        };
        if path.first().and_then(Value::as_str) != Some("ai") || change["remove"] == true {
            return true;
        }
        let v = &change["value"];
        match path.get(1).and_then(Value::as_str) {
            None => {
                v.is_object() && v.get("apiKey").is_none_or(key) && v.get("keys").is_none_or(keys)
            }
            Some("apiKey") => path.len() == 2 && key(v),
            Some("keys") if path.len() == 2 => keys(v),
            Some("keys") => path.len() == 3 && key(v),
            _ => true,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_model_requests_restrict_the_destination_and_never_take_a_secret_or_prompt() {
        let id = "f".repeat(32);
        let prepare = |value| {
            serde_json::from_value::<Request>(value)
                .unwrap()
                .prepare(9, "")
        };
        let (op, tags) = prepare(json!({"op":"ollamaProbe","id":id})).unwrap();
        assert_eq!(op, "aiStart");
        assert_eq!(
            tags,
            json!({"id":format!("9-{id}"),"url":"http://127.0.0.1:11434/api/tags"})
        );
        let mut pull = json!({"op":"ollamaPull","id":id,"model":"qwen3:1.7b"});
        let (_, data) = prepare(pull.clone()).unwrap();
        assert_eq!(data["url"], "http://127.0.0.1:11434/api/pull");
        assert_eq!(data.as_object().unwrap().len(), 3);
        assert_eq!(
            serde_json::from_str::<Value>(data["body"].as_str().unwrap()).unwrap(),
            json!({"model":"qwen3:1.7b","stream":true})
        );
        for field in ["baseUrl", "apiKey", "alias", "key", "body", "url"] {
            let mut bad = pull.clone();
            bad[field] = json!("extra");
            assert!(serde_json::from_value::<Request>(bad).is_err());
        }
        pull["model"] = json!("other");
        assert_eq!(prepare(pull), Err("operation"));
    }

    #[test]
    fn requires_tls_except_on_loopback_and_restricts_paths() {
        assert_eq!(
            endpoint("https://EXAMPLE.invalid:8443/v1/chat/completions/", false),
            Ok((
                "https://example.invalid:8443/v1/models".into(),
                "example.invalid:8443".into()
            ))
        );
        assert_eq!(
            endpoint("http://127.0.0.1:11434/v1/models", true)
                .unwrap()
                .0,
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        for raw in [
            "http://example.invalid",
            "https://a:b@host",
            "http://localhost.other",
            "https://a/?key=v",
            "file:///local",
            "https://a/#fragment",
            "https://a\\host",
            "data:,a",
        ] {
            assert_eq!(endpoint(raw, false), Err("ai_url"));
        }
    }

    #[test]
    fn keys_are_host_bound_and_settings_only_store_references() {
        let (_, data) = Request::Store {
            host: "a.invalid".into(),
            key: "test-token".into(),
        }
        .prepare(1, "unique")
        .unwrap();
        let reference = data["token"].as_str().unwrap();
        assert_ne!(data["alias"], alias("b.invalid", reference).unwrap());
        assert!(settings_safe(&[
            json!({"path":["ai","keys","a.invalid"],"value":reference}),
            json!({"path":["ai","apiKey"],"value":reference}),
            json!({"path":["ai","keys"],"remove":true})
        ]));
        for change in [
            json!({"path":["ai"], "value":{"apiKey":"test-token"}}),
            json!({"path":["ai","keys"], "value":{"a.invalid":"test-token"}}),
            json!({"path":["ai","apiKey"], "value":"test-token"}),
            json!({"path":["ai","keys","a.invalid"], "value":"test-token"}),
        ] {
            assert!(!settings_safe(&[change]));
        }
        let request = |token: &str| {
            serde_json::from_value::<Request>(json!({
            "op":"start","id":"a".repeat(32),"baseUrl":"https://a.invalid/v1","apiKey":token,
            "body":{"model":"test","messages":[{"role":"user","content":"hello"}],"stream":true},
        })).unwrap().prepare(2,"")
        };
        assert_eq!(request("test-token"), Err("ai_key"));
        let (_, req) = request(reference).unwrap();
        assert_eq!(req["alias"], data["alias"]);
        assert!(req.get("key").is_none());
        assert_ne!(stream_id(&"a".repeat(32), 1), stream_id(&"a".repeat(32), 2));
        assert!(stream_id("", 2).is_err());
    }
}
