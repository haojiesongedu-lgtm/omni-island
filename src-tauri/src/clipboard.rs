use arboard::{Clipboard, Error};
use serde::Serialize;
use std::{
    collections::{hash_map::DefaultHasher, VecDeque},
    hash::{Hash, Hasher},
    sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CAPACITY: usize = 24;
const MAX_BYTES: usize = 16 * 1024;
const POLL: Duration = Duration::from_millis(600);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: u64,
    text: String,
    copied_at: u64,
}

#[derive(Serialize)]
pub struct Snapshot {
    active: bool,
    entries: Vec<Entry>,
    error: Option<String>,
}

struct History {
    active: bool,
    entries: VecDeque<Entry>,
    error: Option<String>,
    previous: Option<u64>,
    next_id: u64,
}

impl Default for History {
    fn default() -> Self {
        Self {
            active: true,
            entries: VecDeque::new(),
            error: None,
            previous: None,
            next_id: 0,
        }
    }
}

impl History {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            active: self.active,
            entries: self.entries.iter().cloned().collect(),
            error: self.error.clone(),
        }
    }

    fn observe(&mut self, text: String) {
        if !self.active || text.len() > MAX_BYTES || text.trim().is_empty() {
            self.previous = None;
            return;
        }
        let mut hasher = DefaultHasher::new();
        text.hash(&mut hasher);
        let digest = hasher.finish();
        if self.previous.replace(digest) == Some(digest) {
            return;
        }
        self.entries.retain(|entry| entry.text != text);
        self.next_id += 1;
        self.entries.push_front(Entry {
            id: self.next_id,
            text,
            copied_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        });
        self.entries.truncate(CAPACITY);
    }

    fn clear(&mut self) {
        self.entries.clear();
    }
}

enum Request {
    Status,
    Recording(bool),
    Clear,
    Restore(u64),
    CopyPath(String),
}

type Job = (Request, SyncSender<Result<Snapshot, String>>);

pub struct Service(Option<SyncSender<Job>>);

impl Service {
    pub fn start() -> Self {
        let (sender, receiver) = mpsc::sync_channel(32);
        let started = std::thread::Builder::new()
            .name("omni-clipboard".into())
            .spawn(move || run(receiver))
            .is_ok();
        Self(started.then_some(sender))
    }

    fn request(&self, request: Request) -> Result<Snapshot, String> {
        let sender = self.0.as_ref().ok_or("剪贴板服务不可用")?;
        let (respond, result) = mpsc::sync_channel(1);
        sender
            .try_send((request, respond))
            .map_err(|_| "剪贴板服务暂时不可用")?;
        result
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "剪贴板服务响应超时".to_string())?
    }
}

fn clipboard(handle: &mut Option<Clipboard>) -> Result<&mut Clipboard, Error> {
    if handle.is_none() {
        *handle = Some(Clipboard::new()?);
    }
    Ok(handle.as_mut().expect("clipboard initialized"))
}

fn capture(history: &mut History, handle: &mut Option<Clipboard>, skip_current: &mut bool) {
    match clipboard(handle).and_then(|clip| clip.get_text()) {
        Ok(text) => {
            history.error = None;
            if std::mem::take(skip_current) {
                // Baseline the text without retaining it or adding it to the history.
                let mut hasher = DefaultHasher::new();
                text.hash(&mut hasher);
                history.previous = Some(hasher.finish());
            } else {
                history.observe(text);
            }
        }
        Err(Error::ContentNotAvailable) => {
            history.previous = None;
            history.error = None;
            *skip_current = false;
        }
        Err(_) => history.error = Some("无法读取系统剪贴板，将继续重试".into()),
    }
}

fn run(receiver: Receiver<Job>) {
    let mut history = History::default();
    let mut handle = None;
    let mut skip_current = true;
    let mut next_capture = Instant::now();
    loop {
        if history.active && Instant::now() >= next_capture {
            capture(&mut history, &mut handle, &mut skip_current);
            next_capture = Instant::now() + POLL;
        }
        let received = if history.active {
            receiver.recv_timeout(next_capture.saturating_duration_since(Instant::now()))
        } else {
            receiver.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        let (request, reply) = match received {
            Ok(job) => job,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let result = match request {
            Request::Recording(active) => {
                if active && !history.active {
                    skip_current = true;
                    next_capture = Instant::now() + POLL;
                    // Take a fresh baseline before acknowledging that recording resumed.
                    capture(&mut history, &mut handle, &mut skip_current);
                }
                history.active = active;
                if !active {
                    history.error = None;
                }
                Ok(())
            }
            Request::Clear => {
                history.clear();
                skip_current = true;
                if history.active {
                    capture(&mut history, &mut handle, &mut skip_current);
                }
                Ok(())
            }
            Request::Restore(id) => history
                .entries
                .iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| "该条记录已不存在".to_string())
                .and_then(|entry| write(&mut handle, entry.text.clone())),
            Request::CopyPath(path) => write(&mut handle, path),
            Request::Status => Ok(()),
        };
        let _ = reply.send(result.map(|()| history.snapshot()));
    }
}

fn write(handle: &mut Option<Clipboard>, text: String) -> Result<(), String> {
    clipboard(handle)
        .and_then(|clip| clip.set_text(text))
        .map_err(|_| "无法写入系统剪贴板".into())
}

async fn request(service: &Service, message: Request) -> Result<Snapshot, String> {
    let service = Service(service.0.clone());
    tauri::async_runtime::spawn_blocking(move || service.request(message))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn clipboard_status(service: tauri::State<'_, Service>) -> Result<Snapshot, String> {
    request(&service, Request::Status).await
}

#[tauri::command]
pub async fn clipboard_recording(
    service: tauri::State<'_, Service>,
    enabled: bool,
) -> Result<Snapshot, String> {
    request(&service, Request::Recording(enabled)).await
}

#[tauri::command]
pub async fn clipboard_clear(service: tauri::State<'_, Service>) -> Result<Snapshot, String> {
    request(&service, Request::Clear).await
}

#[tauri::command]
pub async fn clipboard_restore(
    service: tauri::State<'_, Service>,
    id: u64,
) -> Result<Snapshot, String> {
    request(&service, Request::Restore(id)).await
}

#[tauri::command]
pub async fn shelf_copy_path(
    service: tauri::State<'_, Service>,
    path: String,
) -> Result<(), String> {
    if path.is_empty() || path.len() > MAX_BYTES || !std::path::Path::new(&path).is_absolute() {
        return Err("需要有效的绝对文件路径".into());
    }
    request(&service, Request::CopyPath(path)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_recording_respects_capacity_pause_and_clear() {
        let mut history = History::default();
        assert!(history.snapshot().active);
        history.observe("first copy".into());
        assert_eq!(history.entries.len(), 1);
        for number in 0..30 {
            history.observe(format!("entry {number}"));
        }
        history.observe("entry 28".into());
        assert_eq!(history.entries.len(), CAPACITY);
        assert_eq!(history.entries[0].text, "entry 28");
        assert_eq!(
            history
                .entries
                .iter()
                .filter(|item| item.text == "entry 28")
                .count(),
            1
        );
        history.observe("x".repeat(MAX_BYTES + 1));
        assert_eq!(history.entries.len(), CAPACITY);
        history.active = false;
        history.observe("copied during a pause".into());
        assert!(!history
            .entries
            .iter()
            .any(|item| item.text == "copied during a pause"));
        history.clear();
        assert!(history.entries.is_empty());
        history.active = true;
        history.observe("copied after resume".into());
        assert_eq!(history.entries[0].text, "copied after resume");
    }
}
