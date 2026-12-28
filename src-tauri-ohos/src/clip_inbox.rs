//! Optional browser extension inbox. The listener owns no vault, file handle,
//! IPC sender or callback. Even a valid POST can only queue data for review.
//! The queue belongs to one Active instance and is dropped with its grant.
use crate::vault::Result;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const MAX_HEADERS: usize = 16 * 1024;
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_WAIT: Duration = Duration::from_secs(5);
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Status,
    Configure {
        enabled: bool,
        port: u16,
        #[serde(rename = "localizeImages")]
        localize: bool,
        #[serde(rename = "fullPageFallback")]
        fallback: bool,
        #[serde(rename = "discardThrough")]
        discard_through: Option<u64>,
    },
    Peek,
    Resolve {
        id: u64,
    },
}

struct Item {
    id: u64,
    body: Vec<u8>,
}

#[derive(Default)]
struct Queue {
    items: VecDeque<Item>,
    localize: bool,
    fallback: bool,
}

pub struct Server {
    port: u16,
    queue: Arc<Mutex<Queue>>,
    stopped: Arc<AtomicBool>,
    worker: thread::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        self.worker.thread().unpark();
        // A slow or half-written local request must never delay a grant
        // change. The detached worker only holds the OLD in-memory inbox.
    }
}

impl Server {
    pub fn check_first(&self, id: u64) -> Result<()> {
        let q = self.queue.lock().map_err(|_| "io")?;
        if q.items.front().is_some_and(|item| item.id == id) {
            Ok(())
        } else {
            Err("stale")
        }
    }

    fn start(port: u16, localize: bool, fallback: bool) -> Result<Self> {
        let listener = (port..=port.saturating_add(10))
            .find_map(|p| TcpListener::bind((Ipv4Addr::LOCALHOST, p)).ok())
            .ok_or("clip_port")?;
        listener.set_nonblocking(true).map_err(|_| "clip_port")?;
        let bound = listener.local_addr().map_err(|_| "clip_port")?.port();
        let queue = Arc::new(Mutex::new(Queue {
            localize,
            fallback,
            ..Queue::default()
        }));
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        let inbox = queue.clone();
        let worker = thread::Builder::new()
            .name("clip-review".into())
            .spawn(move || {
                while !stop.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((mut stream, addr)) if addr.ip().is_loopback() => {
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
                            let reply = read_request(&mut stream, bound)
                                .and_then(|req| respond(req, &inbox, &stop, bound));
                            write_response(&mut stream, reply);
                        }
                        Ok(_) => (),
                        Err(_) => thread::park_timeout(Duration::from_millis(120)),
                    }
                }
            })
            .map_err(|_| "clip_port")?;
        Ok(Self {
            port: bound,
            stopped,
            worker,
            queue,
        })
    }

    fn status(&self) -> Result<Value> {
        let q = self.queue.lock().map_err(|_| "io")?;
        Ok(
            json!({"running": true, "port": self.port, "pending": q.items.len(),
            "lastPending": q.items.back().map(|item| item.id)}),
        )
    }
}

pub fn run(slot: &mut Option<Server>, request: Request) -> Result<Value> {
    match request {
        Request::Configure {
            enabled: false,
            discard_through,
            ..
        } => {
            // A clip can arrive while a confirmation or settings flush is
            // pending. Never silently discard a newer item on shutdown.
            if let Some(server) = slot {
                let q = server.queue.lock().map_err(|_| "io")?;
                if q.items
                    .back()
                    .is_some_and(|item| Some(item.id) != discard_through)
                {
                    return Err("clip_pending");
                }
                server.stopped.store(true, Ordering::Release);
            }
            *slot = None;
        }
        Request::Configure {
            enabled: true,
            port,
            localize,
            fallback,
            ..
        } => {
            if port < 1024 {
                return Err("clip_port");
            }
            if let Some(server) = slot {
                if server.port == port {
                    let mut q = server.queue.lock().map_err(|_| "io")?;
                    q.localize = localize;
                    q.fallback = fallback;
                } else {
                    // Pending reviews must not disappear when changing ports.
                    let q = server.queue.lock().map_err(|_| "io")?;
                    if !q.items.is_empty() {
                        return Err("clip_pending");
                    }
                    let next = Server::start(port, localize, fallback)?;
                    server.stopped.store(true, Ordering::Release);
                    drop(q);
                    *slot = Some(next);
                }
            } else {
                *slot = Some(Server::start(port, localize, fallback)?);
            }
        }
        Request::Peek => {
            let q = slot
                .as_ref()
                .ok_or("stale")?
                .queue
                .lock()
                .map_err(|_| "io")?;
            let Some(item) = q.items.front() else {
                return Ok(Value::Null);
            };
            let payload: Value = serde_json::from_slice(&item.body).map_err(|_| "encoding")?;
            return Ok(json!({"id": item.id, "payload": payload}));
        }
        Request::Resolve { id } => {
            let mut q = slot
                .as_ref()
                .ok_or("stale")?
                .queue
                .lock()
                .map_err(|_| "io")?;
            if !q.items.front().is_some_and(|item| item.id == id) {
                return Err("stale");
            }
            q.items.pop_front();
        }
        Request::Status => (),
    }
    match slot {
        Some(server) => server.status(),
        None => Ok(json!({"running": false, "port": null, "pending": 0})),
    }
}

enum Http {
    Health,
    Clip(Vec<u8>),
}
type Response<T> = std::result::Result<T, u16>;

fn extension(s: &str) -> bool {
    if let Some(id) = s.strip_prefix("chrome-extension://") {
        return id.len() == 32 && id.bytes().all(|b| matches!(b, b'a'..=b'p'));
    }
    s.strip_prefix("moz-extension://").is_some_and(|id| {
        id.len() == 36
            && id.bytes().enumerate().all(|(i, b)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    b == b'-'
                } else {
                    b.is_ascii_hexdigit()
                }
            })
    })
}

fn parse_head(raw: &[u8], port: u16) -> Response<usize> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut req = httparse::Request::new(&mut headers);
    if !req.parse(raw).map_err(|_| 400u16)?.is_complete() {
        return Err(400);
    }
    let header = |name: &str| -> Response<Option<&str>> {
        let mut iter = req
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case(name));
        let first = iter.next();
        if iter.next().is_some() {
            return Err(400);
        }
        first
            .map(|h| {
                std::str::from_utf8(h.value)
                    .map(str::trim)
                    .map_err(|_| 400u16)
            })
            .transpose()
    };
    let host = header("host")?.ok_or(403u16)?;
    if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
        return Err(403);
    }
    let origin = header("origin")?;
    if origin.is_some_and(|v| !extension(v)) {
        return Err(403);
    }
    if header("transfer-encoding")?.is_some() || header("content-encoding")?.is_some() {
        return Err(400);
    }
    let len = header("content-length")?.unwrap_or("0");
    if len.is_empty() || !len.bytes().all(|c| c.is_ascii_digit()) {
        return Err(400);
    }
    let len: usize = len.parse().map_err(|_| 413u16)?;
    if len > MAX_BODY {
        return Err(413);
    }
    match (req.method, req.path) {
        (Some("GET"), Some("/health")) if len == 0 => Ok(0),
        (Some("POST"), Some("/clip")) => {
            if origin.is_none() {
                return Err(403);
            }
            let mime = header("content-type")?
                .unwrap_or("")
                .split(';')
                .next()
                .unwrap_or("");
            if !mime.trim().eq_ignore_ascii_case("application/json") || len == 0 {
                return Err(400);
            }
            Ok(len)
        }
        _ => Err(404),
    }
}

fn read_request(stream: &mut TcpStream, port: u16) -> Response<Http> {
    let deadline = Instant::now() + MAX_WAIT;
    let mut raw = Vec::new();
    let mut chunk = [0; 8192];
    let mut expected = None;
    loop {
        let left = deadline
            .checked_duration_since(Instant::now())
            .ok_or(400u16)?;
        stream.set_read_timeout(Some(left)).map_err(|_| 400u16)?;
        let n = stream.read(&mut chunk).map_err(|_| 400u16)?;
        if n == 0 {
            return Err(400);
        }
        let scan = raw.len().saturating_sub(3);
        raw.extend_from_slice(&chunk[..n]);
        if expected.is_none() {
            if let Some(i) = raw[scan..].windows(4).position(|x| x == b"\r\n\r\n") {
                let end = scan + i + 4;
                if end > MAX_HEADERS {
                    return Err(413);
                }
                let len = parse_head(&raw[..end], port)?;
                if len == 0 {
                    return Ok(Http::Health);
                }
                raw.drain(..end);
                expected = Some(len);
            } else if raw.len() >= MAX_HEADERS {
                return Err(413);
            }
        }
        if let Some(len) = expected {
            if raw.len() > len {
                return Err(400);
            }
            if raw.len() == len {
                return Ok(Http::Clip(raw));
            }
        }
    }
}

fn validate_payload(body: &[u8]) -> Response<Vec<u8>> {
    // Bound array elements before ever constructing a serde_json::Value
    // tree. Unknown extension fields are ignored by the typed deserializer.
    #[derive(Deserialize, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Payload {
        title: String,
        url: String,
        markdown: String,
        #[serde(default)]
        byline: String,
        #[serde(default)]
        site_name: String,
        #[serde(default)]
        excerpt: String,
        #[serde(default)]
        published: String,
        #[serde(default)]
        folder: String,
        #[serde(default)]
        template: String,
        #[serde(default)]
        clip_type: String,
        #[serde(default)]
        tags: Vec<String>,
        #[serde(default)]
        images: Vec<Image>,
        screenshot: Option<Shot>,
    }
    #[derive(Deserialize, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Image {
        url: String,
        data_uri: Option<String>,
    }
    #[derive(Deserialize, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Shot {
        data_uri: String,
    }

    let p: Payload = serde_json::from_slice(body).map_err(|_| 400u16)?;
    let max_data = 5 * 1024 * 1024 * 4 / 3 + 64;
    if p.markdown.len() > 2 * 1024 * 1024
        || p.excerpt.len() > 32 * 1024
        || [
            &p.byline,
            &p.site_name,
            &p.published,
            &p.folder,
            &p.template,
        ]
        .iter()
        .any(|v| v.len() > 4096)
        || p.title.len() > 4096
        || p.url.len() > 8192
        || p.images.len() > 30
        || p.tags.len() > 128
        || p.tags.iter().any(|t| t.len() > 512)
        || p.images
            .iter()
            .any(|i| i.url.len() > 8192 || i.data_uri.as_ref().is_some_and(|d| d.len() > max_data))
        || p.screenshot
            .as_ref()
            .is_some_and(|s| s.data_uri.len() > max_data)
    {
        return Err(413);
    }
    if !matches!(
        p.clip_type.as_str(),
        "" | "page" | "selection" | "screenshot"
    ) || (p.clip_type == "screenshot") != p.screenshot.is_some()
        || (p.markdown.trim().is_empty() && p.screenshot.is_none())
        || !url::Url::parse(&p.url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
        })
    {
        return Err(400);
    }
    // Retain only the fields needed to review the clipping, never opaque
    // nested properties supplied by another process.
    serde_json::to_vec(&p).map_err(|_| 400u16)
}

fn respond(
    mut req: Http,
    inbox: &Mutex<Queue>,
    stop: &AtomicBool,
    port: u16,
) -> Response<(u16, Value)> {
    if let Http::Clip(body) = &mut req {
        *body = validate_payload(body)?;
    }
    let mut q = inbox.lock().map_err(|_| 500u16)?;
    if stop.load(Ordering::Acquire) {
        return Err(409);
    }
    match req {
        Http::Health => Ok((
            200,
            json!({
                "ok": true, "app": "notelume", "port": port, "hasVault": true, "reviewRequired": true,
                "localizeImages": q.localize, "fullPageFallback": q.fallback,
            }),
        )),
        Http::Clip(body) => {
            let total: usize = q.items.iter().map(|item| item.body.len()).sum();
            if q.items.len() >= 5 || total + body.len() > MAX_BODY {
                return Err(429);
            }
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            q.items.push_back(Item { id, body });
            // No information about the user's notes or destination leaves
            // the application, including while reviewing a pending clip.
            Ok((
                202,
                json!({"pendingReview":true, "title":"请在 NoteLume 中确认保存"}),
            ))
        }
    }
}

fn write_response(stream: &mut TcpStream, reply: Response<(u16, Value)>) {
    let (status, data) = reply.unwrap_or_else(|code| {
        let message = match code {
            403 => "仅允许本机浏览器扩展",
            413 => "剪藏内容超出大小限制",
            429 => "请先在 NoteLume 中处理待确认的剪藏",
            _ => "无法接收这条剪藏",
        };
        (code, json!({"message":message}))
    });
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        _ => "Bad Request",
    };
    let body = data.to_string();
    let _ = write!(stream, "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len());
}

#[cfg(test)]
mod tests {
    use super::*;
    const ORIGIN: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const BODY: &str = r#"{"title":"摘录","url":"https://example.test","markdown":"**你好**","clipType":"selection"}"#;

    fn head(port: u16) -> String {
        format!("POST /clip HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nOrigin: {ORIGIN}\r\nContent-Length: {}\r\n\r\n", BODY.len())
    }

    #[test]
    fn only_accepts_bounded_json_from_an_extension_on_the_bound_port() {
        let h = head(3210);
        assert_eq!(parse_head(h.as_bytes(), 3210), Ok(BODY.len()));
        assert_eq!(parse_head(h.as_bytes(), 3211), Err(403));
        for invalid in [
            h.replace("127.0.0.1", "other.test"),
            h.replace(ORIGIN, "https://example.test"),
            h.replace(ORIGIN, "chrome-extension://"),
            h.replace(&format!("Origin: {ORIGIN}\r\n"), ""),
            h.replace("application/json", "text/plain"),
            h.replace(
                "Content-Length:",
                "Transfer-Encoding: chunked\r\nContent-Length:",
            ),
            h.replace("Content-Length:", "Content-Length: 1\r\nContent-Length:"),
            h.replace("Content-Length:", "Content-Length: 999999999"),
        ] {
            assert!(parse_head(invalid.as_bytes(), 3210).is_err());
        }
    }

    #[test]
    fn loopback_delivery_waits_for_review_and_a_stale_id_cannot_acknowledge_another_item() {
        let mut server = Some(Server::start(0, true, false).unwrap());
        let port = server.as_ref().unwrap().port;
        let send = |raw: &str| {
            let mut conn = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            conn.write_all(raw.as_bytes()).unwrap();
            let mut text = String::new();
            conn.read_to_string(&mut text).unwrap();
            text
        };
        let health = send(&format!(
            "GET /health HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"
        ));
        assert!(
            health.contains("\"localizeImages\":true")
                && health.contains("\"reviewRequired\":true")
        );
        let result = send(&(head(port) + BODY));
        assert!(result.contains("202 Accepted") && result.contains("\"pendingReview\":true"));
        assert!(!result.contains("example.test"));
        let item = run(&mut server, Request::Peek).unwrap();
        assert_eq!(item["payload"]["title"], "摘录");
        let id = item["id"].as_u64().unwrap();
        assert_eq!(
            run(&mut server, Request::Resolve { id: id + 1 }),
            Err("stale")
        );
        assert_eq!(run(&mut server, Request::Status).unwrap()["pending"], 1);
        assert_eq!(
            run(&mut server, Request::Resolve { id }).unwrap()["pending"],
            0
        );
        assert_eq!(run(&mut server, Request::Peek).unwrap(), Value::Null);
        assert!(run(
            &mut server,
            Request::Configure {
                enabled: true,
                port: 22,
                localize: false,
                fallback: false,
                discard_through: None,
            }
        )
        .is_err());
        let status = run(
            &mut server,
            Request::Configure {
                enabled: false,
                port,
                localize: false,
                fallback: false,
                discard_through: None,
            },
        )
        .unwrap();
        assert_eq!(status["running"], false);
        assert_eq!(run(&mut server, Request::Peek), Err("stale"));
    }

    #[test]
    fn stopping_requires_consent_for_the_latest_pending_clip() {
        let mut server = Some(Server::start(0, false, false).unwrap());
        let port = server.as_ref().unwrap().port;
        let stop = |discard_through| Request::Configure {
            enabled: false,
            port,
            localize: false,
            fallback: false,
            discard_through,
        };
        let add = |server: &Option<Server>| {
            let s = server.as_ref().unwrap();
            respond(
                Http::Clip(BODY.as_bytes().to_vec()),
                &s.queue,
                &s.stopped,
                port,
            )
            .unwrap();
            s.status().unwrap()["lastPending"].as_u64()
        };
        let old = add(&server);
        assert_eq!(run(&mut server, stop(None)), Err("clip_pending"));
        let new = add(&server);
        assert_ne!(old, new);
        assert_eq!(run(&mut server, stop(old)), Err("clip_pending"));
        assert_eq!(run(&mut server, Request::Status).unwrap()["pending"], 2);
        assert_eq!(run(&mut server, stop(new)).unwrap()["running"], false);
    }

    #[test]
    fn oversized_or_unsafe_entries_never_enter_an_inbox() {
        let queue = Mutex::<Queue>::default();
        let stop = AtomicBool::new(false);
        let send = |text: &str| respond(Http::Clip(text.as_bytes().to_vec()), &queue, &stop, 3210);
        assert_eq!(send(&BODY.replace("https:", "file:")), Err(400));
        assert_eq!(
            send(&BODY.replace("example.test", "name:secret@example.test")),
            Err(400)
        );
        assert_eq!(send(&BODY.replace("selection", "screenshot")), Err(400));
        assert_eq!(
            send(&BODY.replace("你好", &"a".repeat(2 * 1024 * 1024))),
            Err(413)
        );
        for _ in 0..5 {
            assert!(send(BODY).is_ok());
        }
        assert_eq!(send(BODY), Err(429));
        stop.store(true, Ordering::Release);
        assert_eq!(send(BODY), Err(409));
    }
}
