//! 同一用户的桌面更新协调。只在最后一次核对时短暂独占，下载期间照常多开和编辑。
use crate::storage_guard::open_lock_file;
use serde::Serialize;
use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, Manager, Resource, ResourceId, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

// 只把阶段送到界面，避免将下载 URL、系统路径或凭据拼进消息。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Block {
    Updating,
    Unavailable,
    Managed,
    OtherWindows,
    Working,
    Check,
    Download,
    Install,
}

struct Member {
    live: File,
    serial: PathBuf,
    failed: Option<File>,
}

impl Member {
    fn join(dir: &Path, wait: Duration) -> Result<Self, Block> {
        let live = open_lock_file(&dir.join("instances.lock")).map_err(|_| Block::Unavailable)?;
        let start = Instant::now();
        loop {
            match live.try_lock_shared() {
                Ok(()) => break,
                // 重启的新进程可能在旧进程释放文件句柄前就已启动。
                Err(TryLockError::WouldBlock) if start.elapsed() < wait => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(TryLockError::WouldBlock) => return Err(Block::Updating),
                Err(_) => return Err(Block::Unavailable),
            }
        }
        Ok(Self {
            live,
            serial: dir.join("install.lock"),
            failed: None,
        })
    }

    fn exclusive<T>(&mut self, install: impl FnOnce() -> Result<T, Block>) -> Result<T, Block> {
        if self.failed.is_some() {
            return Err(Block::Unavailable);
        }
        // 两个进程不能同时放下共享锁去竞争独占锁，否则其中一个会误判自己是唯一实例。
        let serial = open_lock_file(&self.serial).map_err(|_| Block::Unavailable)?;
        serial.try_lock().map_err(busy_or_io)?;
        self.live.unlock().map_err(|_| Block::Unavailable)?;
        let result = match self.live.try_lock() {
            Ok(()) => {
                let result = install();
                if self.live.unlock().is_err() {
                    self.failed = Some(serial);
                    return Err(Block::Unavailable);
                }
                result
            }
            Err(e) => Err(busy_or_io(e)),
        };
        // 安装被拒或失败后，先恢复本进程的登记。如果登记失败，保留安装锁直到进程退出。
        if self.live.try_lock_shared().is_err() {
            self.failed = Some(serial);
            return Err(Block::Unavailable);
        }
        result
    }
}

fn busy_or_io(e: TryLockError) -> Block {
    match e {
        TryLockError::WouldBlock => Block::OtherWindows,
        _ => Block::Unavailable,
    }
}

#[derive(Clone, Default)]
pub(crate) struct UpdateWork(pub(crate) Arc<RwLock<()>>);

pub(crate) struct DesktopUpdate {
    member: Mutex<Result<Member, Block>>,
    managed: bool,
}

impl DesktopUpdate {
    pub(crate) fn register(app: &tauri::AppHandle) -> Self {
        let join = || {
            let home = app
                .path()
                .app_local_data_dir()
                .map_err(|_| Block::Unavailable)?;
            fs::create_dir_all(&home).map_err(|_| Block::Unavailable)?;
            let dir = crate::note_storage::private_dir(&home.join("desktop-update"))
                .map_err(|_| Block::Unavailable)?;
            Member::join(&dir, Duration::from_secs(1))
        };
        #[cfg(target_os = "linux")]
        let managed = app.env().appimage.is_none();
        #[cfg(not(target_os = "linux"))]
        let managed = false;
        Self {
            member: Mutex::new(join()),
            managed,
        }
    }

    pub(crate) fn blocked(&self) -> bool {
        matches!(self.member.try_lock().as_deref(), Ok(Err(Block::Updating)))
    }

    fn available(&self) -> Result<(), Block> {
        if self.managed {
            return Err(Block::Managed);
        }
        let member = self.member.try_lock().map_err(|_| Block::Working)?;
        match &*member {
            Ok(m) if m.failed.is_none() => Ok(()),
            Ok(_) => Err(Block::Unavailable),
            Err(e) => Err(*e),
        }
    }

    fn run<T>(
        &self,
        work: &UpdateWork,
        sole_window: impl FnOnce() -> bool,
        install: impl FnOnce() -> Result<T, Block>,
    ) -> Result<T, Block> {
        self.available()?;
        let _exclusive = work.0.try_write().map_err(|_| Block::Working)?;
        if !sole_window() {
            return Err(Block::OtherWindows);
        }
        let mut member = self.member.try_lock().map_err(|_| Block::Working)?;
        member.as_mut().map_err(|e| *e)?.exclusive(install)
    }
}

#[tauri::command]
pub(crate) fn desktop_update_blocked(state: tauri::State<'_, DesktopUpdate>) -> bool {
    state.blocked()
}

#[derive(Serialize)]
pub(crate) struct Offer {
    rid: ResourceId,
    version: String,
    body: Option<String>,
}

#[tauri::command]
pub(crate) async fn check_desktop_update(webview: Webview) -> Result<Option<Offer>, Block> {
    webview.state::<DesktopUpdate>().available()?;
    let updater = webview.updater().map_err(|_| Block::Check)?;
    let update = updater.check().await.map_err(|_| Block::Check)?;
    Ok(update.map(|u| Offer {
        version: u.version.clone(),
        body: u.body.clone(),
        rid: webview.resources_table().add(u),
    }))
}

#[derive(Serialize)]
pub(crate) struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

// 公钥、版本、下载地址、签名和字节始终由同一份原生 Update 绑定，前端只拿本窗口的资源号。
struct Package {
    update: Arc<Update>,
    bytes: Vec<u8>,
}
impl Resource for Package {}

#[tauri::command]
pub(crate) async fn download_desktop_update(
    webview: Webview,
    rid: ResourceId,
    progress: Channel<Progress>,
) -> Result<ResourceId, Block> {
    webview.state::<DesktopUpdate>().available()?;
    let update = webview
        .resources_table()
        .get::<Update>(rid)
        .map_err(|_| Block::Download)?;
    let mut downloaded = 0;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                let _ = progress.send(Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|_| Block::Download)?;
    Ok(webview.resources_table().add(Package { update, bytes }))
}

#[tauri::command(async)]
pub(crate) fn install_desktop_update(webview: Webview, rid: ResourceId) -> Result<(), Block> {
    let package = webview
        .resources_table()
        .get::<Package>(rid)
        .map_err(|_| Block::Install)?;
    let app = webview.app_handle();
    app.state::<DesktopUpdate>().run(
        &app.state::<UpdateWork>(),
        || {
            let windows = app.webview_windows();
            windows.len() == 1 && windows.contains_key(webview.window().label())
        },
        || install_verified(app, &package),
    )
}

fn install_verified(app: &tauri::AppHandle, package: &Package) -> Result<(), Block> {
    // 插件在下载和安装时各自验签。Windows 启动安装器后可直接退出，不能等到这里才保存。
    package
        .update
        .install(&package.bytes)
        .map_err(|_| Block::Install)?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(dir: &Path) -> DesktopUpdate {
        DesktopUpdate {
            member: Mutex::new(Member::join(dir, Duration::ZERO)),
            managed: false,
        }
    }

    #[test]
    fn only_the_last_instance_can_install_and_failure_restores_its_membership() {
        let dir = crate::tests::temp_case("m02");
        {
            let first = host(&dir);
            let second = host(&dir);
            let work = UpdateWork::default();
            for app in [&first, &second, &first] {
                assert_eq!(
                    app.run(&work, || true, || panic!("another running instance")),
                    Err::<(), _>(Block::OtherWindows)
                );
            }
            drop(first);
            // 文件锁在不同 runner 的内核/文件系统上释放时机可能有极短差异。
            // 前一个句柄已经 drop 后，允许在这个交接窗口重试，真正的多窗口结果仍会超时失败。
            let deadline = Instant::now() + Duration::from_secs(1);
            let result = loop {
                let result = second.run(
                    &work,
                    || true,
                    || {
                        assert!(host(&dir).blocked(), "no launch during installation");
                        assert!(work.0.try_read().is_err(), "no new clip or window");
                        Err::<(), _>(Block::Install)
                    },
                );
                if result != Err(Block::OtherWindows) || Instant::now() >= deadline {
                    break result;
                }
                std::thread::sleep(Duration::from_millis(1));
            };
            assert_eq!(result, Err(Block::Install));
            assert!(work.0.try_read().is_ok());
            let third = host(&dir);
            assert_eq!(
                third.run(&work, || true, || Ok(())),
                Err(Block::OtherWindows)
            );
            drop(third);
            assert_eq!(second.run(&work, || true, || Ok(42)), Ok(42));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn no_install_with_more_windows_background_work_or_unavailable_registration() {
        let dir = crate::tests::temp_case("m02-work");
        {
            let mut app = host(&dir);
            let work = UpdateWork::default();
            let never = || -> Result<(), Block> { panic!("installer must not run") };
            assert_eq!(app.run(&work, || false, never), Err(Block::OtherWindows));
            let in_flight = work.0.read().unwrap();
            assert_eq!(app.run(&work, || true, never), Err(Block::Working));
            drop(in_flight);
            app.managed = true;
            assert_eq!(app.run(&work, || true, never), Err(Block::Managed));
            let unavailable = host(&dir.join("missing"));
            assert!(!unavailable.blocked());
            assert_eq!(
                unavailable.run(&work, || true, never),
                Err(Block::Unavailable)
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn simultaneous_install_attempts_cannot_both_drop_their_registration() {
        let dir = crate::tests::temp_case("m02-race");
        {
            let apps = [host(&dir), host(&dir)];
            let barrier = std::sync::Barrier::new(2);
            std::thread::scope(|scope| {
                for app in &apps {
                    let barrier = &barrier;
                    scope.spawn(move || {
                        let work = UpdateWork::default();
                        barrier.wait();
                        for _ in 0..32 {
                            let result = app.run(&work, || true, || Ok(()));
                            assert_eq!(result, Err(Block::OtherWindows));
                        }
                    });
                }
            });
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn real_process_locks_exclude_editors_and_late_arrivals() {
        const PARENT: &str = "NL_M02_TEST_PARENT";
        let id = std::env::var(PARENT)
            .ok()
            .map(|s| s.parse::<u32>().unwrap());
        let dir = std::env::temp_dir().join(format!(
            "notelume-m02-process-{}",
            id.unwrap_or_else(std::process::id)
        ));
        let work = UpdateWork::default();
        if id.is_some() {
            let child = host(&dir);
            if dir.join("installing").exists() {
                assert!(child.blocked());
            } else {
                assert_eq!(
                    child.run(&work, || true, || Ok(())),
                    Err(Block::OtherWindows)
                );
            }
            return;
        }
        fs::create_dir(&dir).unwrap();
        let check_child = || {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "desktop_update::tests::real_process_locks_exclude_editors_and_late_arrivals",
                ])
                .env(PARENT, std::process::id().to_string())
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        };
        {
            let parent = host(&dir);
            check_child();
            parent
                .run(
                    &work,
                    || true,
                    || {
                        fs::write(dir.join("installing"), []).unwrap();
                        check_child();
                        Ok(())
                    },
                )
                .unwrap();
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
