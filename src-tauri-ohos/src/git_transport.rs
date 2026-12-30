//! Stateless smart HTTP for the bundled, network-free libgit2. The private
//! scheme is only a routing key. It cannot be used to pick a host, run a Git
//! helper, read a credential, or make arbitrary requests through ArkTS.
use super::*;
use git2::transport::{self, Service, SmartSubtransport, SmartSubtransportStream, Transport};
use std::{
    cell::RefCell,
    io::Cursor,
    sync::{Arc, Mutex, OnceLock},
};

const ROUTE: &str = "notelumesync://approved/repository";
pub(super) const LIMIT: usize = 16 * 1024 * 1024;
const MAX_ROUNDS: u32 = 48;

pub struct Exchange {
    pub service: &'static str,
    pub body: Option<Vec<u8>>,
}

pub type Rpc = Arc<dyn Fn(Exchange) -> Result<Vec<u8>> + Send + Sync>;

struct Budget {
    left: usize,
    rounds: u32,
    error: Option<&'static str>,
}

struct SessionRpc {
    push: bool,
    send: Rpc,
    budget: Mutex<Budget>,
}

impl SessionRpc {
    fn debit(&self, size: usize, start: bool) -> Result<()> {
        let mut guard = self.budget.lock().map_err(|_| "git_network")?;
        if let Some(error) = guard.error {
            return Err(error);
        }
        if start {
            guard.rounds = guard.rounds.checked_sub(1).ok_or("too_large")?;
        }
        guard.left = guard.left.checked_sub(size).ok_or("too_large")?;
        Ok(())
    }

    fn fail(&self, code: &'static str) -> io::Error {
        if let Ok(mut guard) = self.budget.lock() {
            guard.error.get_or_insert(code);
        }
        io::Error::other(code)
    }
}

struct TransportSession(Arc<SessionRpc>);

struct Stream {
    current: Arc<SessionRpc>,
    request: Option<Exchange>,
    response: Option<Cursor<Vec<u8>>>,
}

impl SmartSubtransport for TransportSession {
    fn action(
        &self,
        url: &str,
        action: Service,
    ) -> std::result::Result<Box<dyn SmartSubtransportStream>, git2::Error> {
        let upload = matches!(action, Service::UploadPackLs | Service::UploadPack);
        if url != ROUTE || upload == self.0.push {
            return Err(git2::Error::from_str("unapproved operation"));
        }
        let listing = matches!(action, Service::UploadPackLs | Service::ReceivePackLs);
        Ok(Box::new(Stream {
            current: self.0.clone(),
            request: Some(Exchange {
                service: if upload {
                    "git-upload-pack"
                } else {
                    "git-receive-pack"
                },
                body: if listing { None } else { Some(Vec::new()) },
            }),
            response: None,
        }))
    }

    fn close(&self) -> std::result::Result<(), git2::Error> {
        Ok(())
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let body = self
            .request
            .as_mut()
            .and_then(|r| r.body.as_mut())
            .ok_or_else(|| self.current.fail("git_protocol"))?;
        if body.len().saturating_add(buf.len()) > LIMIT {
            return Err(self.current.fail("too_large"));
        }
        self.current
            .debit(buf.len(), false)
            .map_err(|code| self.current.fail(code))?;
        body.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if let Some(exchange) = self.request.take() {
            self.current
                .debit(0, true)
                .map_err(|code| self.current.fail(code))?;
            let service = exchange.service;
            let listing = exchange.body.is_none();
            // Sending is deferred until libgit2 has finished writing this RPC.
            // On failure the stream is consumed: a push must never be replayed.
            let bytes = (self.current.send)(exchange).map_err(|code| self.current.fail(code))?;
            if bytes.len() > LIMIT || (listing && bytes.len() > 2 * 1024 * 1024) {
                return Err(self.current.fail("too_large"));
            }
            self.current
                .debit(bytes.len(), false)
                .map_err(|code| self.current.fail(code))?;
            if listing {
                let banner = format!("# service={service}\n");
                let prefix = format!("{:04x}{banner}0000", banner.len() + 4);
                if !bytes.starts_with(prefix.as_bytes()) {
                    return Err(self.current.fail("git_protocol"));
                }
            }
            self.response = Some(Cursor::new(bytes));
        }
        self.response
            .as_mut()
            .ok_or_else(|| self.current.fail("git_network"))?
            .read(buf)
    }
}

thread_local! {
    static ACTIVE: RefCell<Option<Arc<SessionRpc>>> = const { RefCell::new(None) };
}

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        ACTIVE.with(|active| {
            active.borrow_mut().take();
        });
    }
}

fn register() -> Result<()> {
    static INSTALLED: OnceLock<Result<()>> = OnceLock::new();
    *INSTALLED.get_or_init(|| {
        // SAFETY: this is the only transport factory registered by the isolated
        // Harmony process. All transport construction goes through this OnceLock
        // before libgit2 connects. No transport is ever unregistered or replaced.
        unsafe {
            transport::register("notelumesync", |remote| {
                let current = ACTIVE
                    .with(|active| active.borrow().clone())
                    .ok_or_else(|| git2::Error::from_str("no active sync"))?;
                Transport::smart(remote, true, TransportSession(current))
            })
        }
        .map_err(git_err)
    })
}

pub(super) fn run<T>(
    repo: &Repository,
    push: bool,
    send: Rpc,
    job: impl FnOnce(&mut git2::Remote<'_>) -> Result<T>,
) -> Result<T> {
    register()?;
    let mut remote = repo.remote_anonymous(ROUTE).map_err(git_err)?;
    // Never let url.*.insteadOf, pushURL, mirrors or a configured refspec
    // change the operation the user saw. Credentials never enter libgit2.
    if remote.url() != Some(ROUTE) || remote.pushurl_bytes().is_some() {
        return Err("git_layout");
    }
    let current = Arc::new(SessionRpc {
        push,
        send,
        budget: Mutex::new(Budget {
            left: LIMIT * 2,
            rounds: MAX_ROUNDS,
            error: None,
        }),
    });
    ACTIVE.with(|active| {
        let mut entry = active.borrow_mut();
        if entry.is_some() {
            return Err("busy");
        }
        *entry = Some(current.clone());
        Ok(())
    })?;
    let _reset = Reset;
    let result = job(&mut remote);
    if let Some(error) = current.budget.lock().map_err(|_| "git_network")?.error {
        return Err(error);
    }
    result
}
