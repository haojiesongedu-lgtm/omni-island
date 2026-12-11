use rustix::process::geteuid;
use std::{
    io,
    os::unix::net::{UnixListener, UnixStream},
};
use tauri::{AppHandle, Manager};

pub enum Claim {
    Primary(Primary),
    Forwarded,
}

pub struct Primary {
    listener: UnixListener,
    #[cfg(target_os = "macos")]
    _lock: std::fs::File,
}

#[cfg(target_os = "linux")]
pub fn claim() -> io::Result<Claim> {
    use std::os::{linux::net::SocketAddrExt, unix::net::SocketAddr};

    let uid = geteuid();
    let address =
        SocketAddr::from_abstract_name(format!("com.omniisland.desktop.{}", uid.as_raw()))?;
    match UnixListener::bind_addr(&address) {
        Ok(listener) => Ok(Claim::Primary(Primary { listener })),
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
            let peer = UnixStream::connect_addr(&address)?;
            if !trusted_peer(&peer) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "invalid instance owner",
                ));
            }
            Ok(Claim::Forwarded)
        }
        Err(error) => Err(error),
    }
}

#[cfg(target_os = "macos")]
pub fn claim() -> io::Result<Claim> {
    use std::{
        fs::{self, TryLockError},
        os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        time::Duration,
    };

    let directory = std::env::temp_dir().join("omniisland");
    match fs::DirBuilder::new().mode(0o700).create(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(&directory)?;
    if !metadata.is_dir() || metadata.uid() != geteuid().as_raw() || metadata.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "invalid instance directory",
        ));
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(directory.join("lock"))?;
    let socket = directory.join("instance");
    match lock.try_lock() {
        Ok(()) => {
            if let Err(error) = fs::remove_file(&socket) {
                if error.kind() != io::ErrorKind::NotFound {
                    return Err(error);
                }
            }
            let listener = UnixListener::bind(socket)?;
            Ok(Claim::Primary(Primary {
                listener,
                _lock: lock,
            }))
        }
        Err(TryLockError::WouldBlock) => {
            // The lock is held before the listener is installed.
            for _ in 0..20 {
                if UnixStream::connect(&socket).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(Claim::Forwarded)
        }
        Err(TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(target_os = "linux")]
fn trusted_peer(peer: &UnixStream) -> bool {
    rustix::net::sockopt::socket_peercred(peer)
        .is_ok_and(|credentials| credentials.uid == geteuid())
}

#[cfg(target_os = "macos")]
fn trusted_peer(_peer: &UnixStream) -> bool {
    // The socket is inside the verified, owner-only directory.
    true
}

pub fn listen(primary: Primary, app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("omni-instance".into())
        .spawn(move || {
            // Move the entire Primary so the macOS lock remains held.
            let primary = primary;
            for peer in primary.listener.incoming().flatten() {
                if trusted_peer(&peer) {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(window) = handle.get_webview_window("main") {
                            crate::interaction::open_panel(&window);
                        }
                    });
                }
            }
        });
}
