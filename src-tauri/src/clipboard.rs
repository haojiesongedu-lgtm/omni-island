use arboard::{Clipboard, Error};
use serde::Serialize;
use std::{
    collections::{hash_map::DefaultHasher, VecDeque},
    hash::{Hash, Hasher},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CAPACITY: usize = 24;
const MAX_BYTES: usize = 16 * 1024;
const POLL: Duration = Duration::from_millis(600);
const OPEN_LIMIT: usize = 10;
const IMAGE_SUPPORT: bool = cfg!(feature = "clipboard-images");

#[cfg(feature = "clipboard-images")]
const MAX_IMAGES: usize = 6;
#[cfg(feature = "clipboard-images")]
const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;
#[cfg(feature = "clipboard-images")]
const MAX_IMAGE_TOTAL_BYTES: usize = 96 * 1024 * 1024;
#[cfg(feature = "clipboard-images")]
const THUMBNAIL_EDGE: u32 = 160;
#[cfg(feature = "clipboard-images")]
const IMAGE_POLL: Duration = Duration::from_millis(2000);

#[cfg_attr(not(feature = "clipboard-images"), allow(dead_code))]
struct StoredImage {
    width: usize,
    height: usize,
    bytes: Vec<u8>,
    digest: u64,
    thumbnail: String,
}

struct Entry {
    id: u64,
    text: String,
    copied_at: u64,
    pinned: bool,
    note: String,
    image: Option<Arc<StoredImage>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageView {
    width: usize,
    height: usize,
    thumbnail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EntryView {
    id: u64,
    text: String,
    copied_at: u64,
    pinned: bool,
    note: String,
    kind: &'static str,
    image: Option<ImageView>,
}

impl Entry {
    fn view(&self) -> EntryView {
        EntryView {
            id: self.id,
            text: self.text.clone(),
            copied_at: self.copied_at,
            pinned: self.pinned,
            note: self.note.clone(),
            kind: if self.image.is_some() {
                "image"
            } else {
                "text"
            },
            image: self.image.as_ref().map(|image| ImageView {
                width: image.width,
                height: image.height,
                thumbnail: image.thumbnail.clone(),
            }),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    active: bool,
    entries: Vec<EntryView>,
    error: Option<String>,
    blocked: u64,
    dropped: u64,
    image_skipped: u64,
    image_support: bool,
}

struct History {
    active: bool,
    entries: VecDeque<Entry>,
    error: Option<String>,
    previous: Option<u64>,
    #[cfg_attr(not(feature = "clipboard-images"), allow(dead_code))]
    previous_image: Option<u64>,
    next_id: u64,
    blocked: u64,
    dropped: u64,
    image_skipped: u64,
}

impl Default for History {
    fn default() -> Self {
        Self {
            active: true,
            entries: VecDeque::new(),
            error: None,
            previous: None,
            previous_image: None,
            next_id: 0,
            blocked: 0,
            dropped: 0,
            image_skipped: 0,
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn text_digest(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

impl History {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            active: self.active,
            entries: self.entries.iter().map(Entry::view).collect(),
            error: self.error.clone(),
            blocked: self.blocked,
            dropped: self.dropped,
            image_skipped: self.image_skipped,
            image_support: IMAGE_SUPPORT,
        }
    }

    fn observe(&mut self, text: String) {
        if !self.active || text.len() > MAX_BYTES || text.trim().is_empty() {
            self.previous = None;
            return;
        }
        let digest = text_digest(&text);
        if self.previous.replace(digest) == Some(digest) {
            return;
        }
        if looks_sensitive(&text) {
            self.blocked += 1;
            return;
        }
        if let Some(index) = self
            .entries
            .iter()
            .position(|entry| entry.image.is_none() && entry.text == text)
        {
            if self.entries[index].pinned {
                return;
            }
            if let Some(mut item) = self.entries.remove(index) {
                item.copied_at = now_ms();
                self.entries.push_front(item);
                return;
            }
        }
        if !self.reserve_slot() {
            return;
        }
        self.next_id += 1;
        self.entries.push_front(Entry {
            id: self.next_id,
            text,
            copied_at: now_ms(),
            pinned: false,
            note: String::new(),
            image: None,
        });
    }

    #[cfg(feature = "clipboard-images")]
    fn observe_image(&mut self, width: usize, height: usize, bytes: Vec<u8>, digest: u64) {
        if !self.active {
            return;
        }
        if let Some(index) = self.entries.iter().position(|entry| {
            entry
                .image
                .as_ref()
                .is_some_and(|image| image.digest == digest)
        }) {
            if self.entries[index].pinned {
                return;
            }
            if let Some(mut item) = self.entries.remove(index) {
                item.copied_at = now_ms();
                self.entries.push_front(item);
                return;
            }
        }
        let thumbnail = match thumbnail_data_url(width, height, &bytes) {
            Some(thumbnail) => thumbnail,
            None => {
                self.image_skipped += 1;
                return;
            }
        };
        while !fits_history(self.image_count(), self.image_bytes(), bytes.len()) {
            match self
                .entries
                .iter()
                .rposition(|entry| entry.image.is_some() && !entry.pinned)
            {
                Some(index) => {
                    self.entries.remove(index);
                }
                None => {
                    self.image_skipped += 1;
                    return;
                }
            }
        }
        if !self.reserve_slot() {
            return;
        }
        self.next_id += 1;
        self.entries.push_front(Entry {
            id: self.next_id,
            text: String::new(),
            copied_at: now_ms(),
            pinned: false,
            note: String::new(),
            image: Some(Arc::new(StoredImage {
                width,
                height,
                bytes,
                digest,
                thumbnail,
            })),
        });
    }

    #[cfg(feature = "clipboard-images")]
    fn image_count(&self) -> usize {
        self.entries
            .iter()
            .filter(|entry| entry.image.is_some())
            .count()
    }

    #[cfg(feature = "clipboard-images")]
    fn image_bytes(&self) -> usize {
        self.entries
            .iter()
            .filter_map(|entry| entry.image.as_ref())
            .map(|image| image.bytes.len())
            .sum()
    }

    // Pinned entries are never evicted; a full history of pins refuses the new entry.
    fn reserve_slot(&mut self) -> bool {
        if self.entries.len() < CAPACITY {
            return true;
        }
        match self.entries.iter().rposition(|entry| !entry.pinned) {
            Some(index) => {
                self.entries.remove(index);
                true
            }
            None => {
                self.dropped += 1;
                false
            }
        }
    }

    fn annotate(&mut self, id: u64, note: String) -> Result<(), String> {
        if note.chars().count() > 120
            || looks_sensitive(&note)
            || note.chars().any(char::is_control)
        {
            return Err("invalid-note".into());
        }
        let entry = self
            .entries
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or("missing")?;
        entry.note = note.trim().to_owned();
        Ok(())
    }

    fn clear(&mut self) {
        self.entries.retain(|entry| entry.pinned);
    }
}

enum Request {
    Status,
    Recording(bool),
    Clear,
    Restore(u64),
    Prepare(u64, u32),
    Note(u64, String),
    Share(Vec<String>),
    Pin { id: u64, pinned: bool },
    CopyPath(String),
    CopyPaths(String),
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

fn capture(
    history: &mut History,
    handle: &mut Option<Clipboard>,
    skip_current: &mut bool,
    #[cfg_attr(not(feature = "clipboard-images"), allow(unused_variables))]
    next_image: &mut Instant,
) {
    match clipboard(handle).and_then(|clip| clip.get_text()) {
        Ok(text) => {
            history.error = None;
            history.previous_image = None;
            if std::mem::take(skip_current) {
                // Baseline the text without retaining it or adding it to the history.
                history.previous = Some(text_digest(&text));
            } else {
                history.observe(text);
            }
        }
        Err(Error::ContentNotAvailable) => {
            history.previous = None;
            history.error = None;
            #[cfg(feature = "clipboard-images")]
            {
                if *skip_current || Instant::now() >= *next_image {
                    *next_image = Instant::now() + IMAGE_POLL;
                    capture_image(history, handle, skip_current);
                }
            }
            #[cfg(not(feature = "clipboard-images"))]
            {
                *skip_current = false;
            }
        }
        Err(_) => history.error = Some("无法读取系统剪贴板，将继续重试".into()),
    }
}

#[cfg(feature = "clipboard-images")]
fn capture_image(history: &mut History, handle: &mut Option<Clipboard>, skip_current: &mut bool) {
    let image = match clipboard(handle).and_then(|clip| clip.get_image()) {
        Ok(image) => image,
        Err(Error::ContentNotAvailable) => {
            history.previous_image = None;
            *skip_current = false;
            return;
        }
        Err(_) => {
            history.error = Some("无法读取剪贴板图片，仅记录文本".into());
            *skip_current = false;
            return;
        }
    };
    let arboard::ImageData {
        width,
        height,
        bytes,
    } = image;
    let bytes = bytes.into_owned();
    let digest = image_digest(width, height, &bytes);
    if std::mem::take(skip_current) {
        history.previous_image = Some(digest);
        return;
    }
    if history.previous_image.replace(digest) == Some(digest) {
        return;
    }
    if !valid_image(width, height, bytes.len()) {
        history.image_skipped += 1;
        return;
    }
    history.error = None;
    history.observe_image(width, height, bytes, digest);
}

#[cfg(feature = "clipboard-images")]
fn valid_image(width: usize, height: usize, size: usize) -> bool {
    size > 0
        && size <= MAX_IMAGE_BYTES
        && width
            .checked_mul(height)
            .and_then(|pixels| pixels.checked_mul(4))
            == Some(size)
}

#[cfg(feature = "clipboard-images")]
fn fits_history(count: usize, used: usize, incoming: usize) -> bool {
    count < MAX_IMAGES
        && used
            .checked_add(incoming)
            .is_some_and(|n| n <= MAX_IMAGE_TOTAL_BYTES)
}

#[cfg(feature = "clipboard-images")]
fn image_digest(width: usize, height: usize, bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    width.hash(&mut hasher);
    height.hash(&mut hasher);
    bytes.hash(&mut hasher);
    hasher.finish()
}

#[cfg(feature = "clipboard-images")]
fn thumbnail_data_url(width: usize, height: usize, bytes: &[u8]) -> Option<String> {
    use base64::Engine;
    use image::ImageEncoder;

    let source = image::RgbaImage::from_raw(width as u32, height as u32, bytes.to_vec())?;
    let long_edge = width.max(height);
    let (target_width, target_height) = if long_edge > THUMBNAIL_EDGE as usize {
        let ratio = f64::from(THUMBNAIL_EDGE) / long_edge as f64;
        (
            ((width as f64 * ratio).round() as u32).max(1),
            ((height as f64 * ratio).round() as u32).max(1),
        )
    } else {
        (width as u32, height as u32)
    };
    let thumbnail = image::imageops::resize(
        &source,
        target_width,
        target_height,
        image::imageops::FilterType::Triangle,
    );
    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(
            thumbnail.as_raw(),
            target_width,
            target_height,
            image::ExtendedColorType::Rgba8,
        )
        .ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    ))
}

fn run(receiver: Receiver<Job>) {
    let mut history = History::default();
    let mut handle = None;
    let mut skip_current = true;
    let mut next_capture = Instant::now();
    let mut next_image = Instant::now();
    loop {
        if history.active && Instant::now() >= next_capture {
            capture(
                &mut history,
                &mut handle,
                &mut skip_current,
                &mut next_image,
            );
            crate::transfer::retain_entry(|id| history.entries.iter().any(|e| e.id == id));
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
                    capture(
                        &mut history,
                        &mut handle,
                        &mut skip_current,
                        &mut next_image,
                    );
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
                    capture(
                        &mut history,
                        &mut handle,
                        &mut skip_current,
                        &mut next_image,
                    );
                }
                Ok(())
            }
            Request::Note(id, note) => history.annotate(id, note),
            Request::Share(paths) => clipboard(&mut handle)
                .and_then(|c| c.set().file_list(&paths))
                .map_err(|_| "share".to_string()),
            Request::Prepare(_, ticket) if !crate::transfer::pending(ticket) => {
                Err("cancelled".into())
            }
            Request::Restore(id) | Request::Prepare(id, _) => {
                match history.entries.iter().find(|entry| entry.id == id) {
                    None => Err("该条记录已不存在".to_string()),
                    Some(entry) => match &entry.image {
                        None => write(&mut handle, entry.text.clone()).map(|_| {
                            if let Request::Prepare(_, ticket) = request {
                                if let Some(clip) = handle.as_mut() {
                                    crate::transfer::prepare(ticket, id, &entry.text, clip);
                                }
                            }
                        }),
                        #[cfg(feature = "clipboard-images")]
                        Some(image) => write_image(&mut handle, image),
                        #[cfg(not(feature = "clipboard-images"))]
                        Some(_) => Err("当前构建不支持图片".into()),
                    },
                }
            }
            Request::Pin { id, pinned } => {
                match history.entries.iter_mut().find(|entry| entry.id == id) {
                    Some(entry) => {
                        entry.pinned = pinned;
                        Ok(())
                    }
                    None => Err("该条记录已不存在".to_string()),
                }
            }
            Request::CopyPath(path) => write(&mut handle, path),
            Request::CopyPaths(paths) => write(&mut handle, paths),
            Request::Status => Ok(()),
        };
        crate::transfer::retain_entry(|id| history.entries.iter().any(|e| e.id == id));
        let _ = reply.send(result.map(|()| history.snapshot()));
    }
}

fn write(handle: &mut Option<Clipboard>, text: String) -> Result<(), String> {
    clipboard(handle)
        .and_then(|clip| clip.set_text(text))
        .map_err(|_| "无法写入系统剪贴板".into())
}

#[cfg(feature = "clipboard-images")]
fn restore_pixels(image: &StoredImage) -> arboard::ImageData<'_> {
    arboard::ImageData {
        width: image.width,
        height: image.height,
        bytes: std::borrow::Cow::Borrowed(&image.bytes),
    }
}

#[cfg(feature = "clipboard-images")]
fn write_image(handle: &mut Option<Clipboard>, image: &StoredImage) -> Result<(), String> {
    clipboard(handle)
        .and_then(|clip| clip.set_image(restore_pixels(image)))
        .map_err(|_| "无法写入剪贴板图片".into())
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
pub async fn clipboard_pin(
    service: tauri::State<'_, Service>,
    id: u64,
    pinned: bool,
) -> Result<Snapshot, String> {
    request(&service, Request::Pin { id, pinned }).await
}

#[tauri::command]
pub async fn clipboard_note(
    service: tauri::State<'_, Service>,
    id: u64,
    note: String,
) -> Result<Snapshot, String> {
    request(&service, Request::Note(id, note)).await
}

#[tauri::command]
pub async fn clipboard_prepare(
    service: tauri::State<'_, Service>,
    id: u64,
    ticket: u32,
) -> Result<bool, String> {
    request(&service, Request::Prepare(id, ticket)).await?;
    Ok(crate::transfer::ready(ticket, id))
}

pub(crate) fn valid_files(paths: &[String]) -> bool {
    !paths.is_empty()
        && paths.len() <= CAPACITY
        && paths
            .iter()
            .all(|p| valid_path(p) && std::path::Path::new(p).exists())
}

#[tauri::command]
pub async fn shelf_share(
    service: tauri::State<'_, Service>,
    paths: Vec<String>,
) -> Result<(), String> {
    if !valid_files(&paths) {
        return Err("missing".into());
    }
    request(&service, Request::Share(paths)).await.map(|_| ())
}

#[tauri::command]
pub fn shelf_reveal(path: String) -> Result<(), String> {
    if !valid_files(std::slice::from_ref(&path)) {
        return Err("missing".into());
    }
    #[cfg(target_os = "macos")]
    if std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(&path)
        .output()
        .is_ok_and(|out| out.status.success())
    {
        return Ok(());
    }
    #[cfg(windows)]
    unsafe {
        use windows::{
            core::HSTRING,
            Win32::{
                System::Com::CoTaskMemFree,
                UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
            },
        };
        let mut id = std::ptr::null_mut();
        if SHParseDisplayName(&HSTRING::from(&path), None, &mut id, 0, None).is_ok() {
            let ok = SHOpenFolderAndSelectItems(id, None, 0).is_ok();
            CoTaskMemFree(Some(id.cast()));
            if ok {
                return Ok(());
            }
        }
    }
    let parent = std::path::Path::new(&path).parent().ok_or("missing")?;
    if !parent.is_dir() {
        return Err("missing".into());
    }
    launch(parent).map_err(|_| "reveal".into())
}

fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\0')
        && path.len() <= MAX_BYTES
        && std::path::Path::new(path).is_absolute()
}

fn join_paths(paths: &[String]) -> Result<String, String> {
    if paths.is_empty() {
        return Err("没有可复制的路径".into());
    }
    if paths.len() > CAPACITY {
        return Err(format!("一次最多复制 {CAPACITY} 条路径"));
    }
    if paths.iter().any(|path| !valid_path(path)) {
        return Err("需要有效的绝对文件路径".into());
    }
    Ok(paths.join("\n"))
}

fn open_one(path: &str) -> Result<(), String> {
    if !valid_path(path) {
        return Err("需要有效的绝对文件路径".into());
    }
    let target = std::path::Path::new(path);
    if !target.exists() {
        return Err("文件不存在或已被移动".into());
    }
    launch(target)
}

// Paths are always passed as a single argument to a fixed executable; no shell is involved,
// so characters such as & ^ % " cannot be reinterpreted.
#[cfg(target_os = "macos")]
fn launch(target: &std::path::Path) -> Result<(), String> {
    let output = std::process::Command::new("/usr/bin/open")
        .arg(target)
        .output()
        .map_err(|error| format!("无法启动系统打开程序：{error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.trim();
    Err(if detail.is_empty() {
        "系统未能打开该文件".to_string()
    } else {
        detail.to_string()
    })
}

#[cfg(target_os = "windows")]
fn launch(target: &std::path::Path) -> Result<(), String> {
    // url.dll,FileProtocolHandler hands the path to ShellExecute without cmd.exe parsing.
    let status = std::process::Command::new("rundll32.exe")
        .arg("url.dll,FileProtocolHandler")
        .arg(target)
        .status()
        .map_err(|error| format!("无法启动系统打开程序：{error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("系统未能打开该文件，可能没有关联的默认程序".to_string())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn launch(target: &std::path::Path) -> Result<(), String> {
    let output = std::process::Command::new("xdg-open")
        .arg(target)
        .output()
        .map_err(|_| "未找到 xdg-open，无法打开文件".to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.trim();
    Err(if detail.is_empty() {
        "系统未能打开该文件".to_string()
    } else {
        detail.to_string()
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFailure {
    path: String,
    reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenReport {
    opened: usize,
    failed: Vec<OpenFailure>,
}

fn open_all(paths: &[String]) -> OpenReport {
    let mut opened = 0;
    let mut failed = Vec::new();
    for path in paths {
        match open_one(path) {
            Ok(()) => opened += 1,
            Err(reason) => failed.push(OpenFailure {
                path: path.clone(),
                reason,
            }),
        }
    }
    OpenReport { opened, failed }
}

#[tauri::command]
pub async fn shelf_copy_path(
    service: tauri::State<'_, Service>,
    path: String,
) -> Result<(), String> {
    if !valid_path(&path) {
        return Err("需要有效的绝对文件路径".into());
    }
    request(&service, Request::CopyPath(path)).await?;
    Ok(())
}

#[tauri::command]
pub async fn shelf_copy_paths(
    service: tauri::State<'_, Service>,
    paths: Vec<String>,
) -> Result<(), String> {
    let joined = join_paths(&paths)?;
    request(&service, Request::CopyPaths(joined)).await?;
    Ok(())
}

#[tauri::command]
pub async fn shelf_open_paths(paths: Vec<String>) -> Result<OpenReport, String> {
    if paths.is_empty() {
        return Err("没有可打开的文件".into());
    }
    if paths.len() > OPEN_LIMIT {
        return Err(format!("一次最多打开 {OPEN_LIMIT} 个文件"));
    }
    tauri::async_runtime::spawn_blocking(move || open_all(&paths))
        .await
        .map_err(|error| error.to_string())
}

const TOKEN_PREFIXES: &[(&str, usize)] = &[
    ("sk-ant-", 24),
    ("sk-proj-", 24),
    ("sk-", 24),
    ("ghp_", 30),
    ("gho_", 30),
    ("ghu_", 30),
    ("ghs_", 30),
    ("ghr_", 30),
    ("github_pat_", 30),
    ("xoxa-", 12),
    ("xoxb-", 12),
    ("xoxp-", 12),
    ("xoxr-", 12),
    ("xoxs-", 12),
    ("AKIA", 16),
    ("ASIA", 16),
    ("AIza", 30),
    ("ya29.", 20),
    ("glpat-", 16),
    ("npm_", 30),
    ("dop_v1_", 30),
    ("sk_live_", 16),
    ("pk_live_", 16),
    ("rk_live_", 16),
    ("SG.", 20),
];

const SECRET_KEYS: &[&str] = &[
    "password",
    "passwd",
    "pwd",
    "secret",
    "apikey",
    "api_key",
    "api-key",
    "accesstoken",
    "access_token",
    "access-token",
    "authtoken",
    "auth_token",
    "auth-token",
    "clientsecret",
    "client_secret",
    "client-secret",
    "privatekey",
    "private_key",
    "private-key",
    "token",
];

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn looks_sensitive(text: &str) -> bool {
    has_private_key_block(text)
        || has_token_prefix(text)
        || has_jwt(text)
        || has_secret_assignment(text)
        || has_card_number(text)
}

fn has_private_key_block(text: &str) -> bool {
    text.to_ascii_uppercase().contains("PRIVATE KEY-----")
}

fn has_token_prefix(text: &str) -> bool {
    let bytes = text.as_bytes();
    TOKEN_PREFIXES.iter().any(|(prefix, tail)| {
        let mut from = 0;
        while let Some(offset) = text[from..].find(prefix) {
            let start = from + offset;
            let value_start = start + prefix.len();
            let boundary = start == 0 || !is_word_byte(bytes[start - 1]);
            let rest = &text[value_start..];
            if boundary
                && rest.chars().count() >= *tail
                && rest
                    .chars()
                    .take(*tail)
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return true;
            }
            from = start + 1;
        }
        false
    })
}

fn has_jwt(text: &str) -> bool {
    let mut index = 0;
    while let Some(offset) = text[index..].find("eyJ") {
        let start = index + offset;
        let end = text[start..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'))
            .map(|offset| start + offset)
            .unwrap_or(text.len());
        let mut segments = text[start..end].split('.');
        let matched = matches!(
            (segments.next(), segments.next(), segments.next()),
            (Some(header), Some(payload), Some(signature))
                if header.len() >= 10 && payload.len() >= 10 && signature.len() >= 8
        );
        if matched {
            return true;
        }
        index = end.max(start + 3);
    }
    false
}

fn has_secret_assignment(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    SECRET_KEYS.iter().any(|key| {
        let mut from = 0;
        while let Some(offset) = lower[from..].find(key) {
            let start = from + offset;
            let end = start + key.len();
            let bounded = (start == 0 || !bytes[start - 1].is_ascii_alphanumeric())
                && (end >= bytes.len() || !is_word_byte(bytes[end]));
            if bounded {
                let mut cursor = end;
                while cursor < bytes.len() && bytes[cursor] == b' ' {
                    cursor += 1;
                }
                if cursor < bytes.len() && (bytes[cursor] == b':' || bytes[cursor] == b'=') {
                    cursor += 1;
                    while cursor < bytes.len() && (bytes[cursor] == b' ' || bytes[cursor] == b'\t')
                    {
                        cursor += 1;
                    }
                    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                        cursor += 1;
                    }
                    let value_end = lower[cursor..]
                        .find(|c: char| {
                            c.is_whitespace()
                                || c == '"'
                                || c == '\''
                                || c == ','
                                || c == ';'
                                || c == '&'
                        })
                        .map(|offset| cursor + offset)
                        .unwrap_or(lower.len());
                    let value = &lower[cursor..value_end];
                    if value.len() >= 6 && value.chars().any(|c| c.is_ascii_alphanumeric()) {
                        return true;
                    }
                }
            }
            from = start + 1;
        }
        false
    })
}

fn luhn(digits: &[u8]) -> bool {
    let mut sum = 0u32;
    let mut double = false;
    for digit in digits.iter().rev() {
        let mut value = u32::from(*digit);
        if double {
            value *= 2;
            if value > 9 {
                value -= 9;
            }
        }
        sum += value;
        double = !double;
    }
    sum % 10 == 0
}

fn has_card_number(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_digit() {
            index += 1;
            continue;
        }
        let mut digits = Vec::new();
        let mut cursor = index;
        while cursor < bytes.len() {
            let byte = bytes[cursor];
            if byte.is_ascii_digit() {
                digits.push(byte - b'0');
                cursor += 1;
                continue;
            }
            let separator = byte == b' ' || byte == b'-';
            if separator && cursor + 1 < bytes.len() && bytes[cursor + 1].is_ascii_digit() {
                cursor += 1;
                continue;
            }
            break;
        }
        if (13..=19).contains(&digits.len())
            && luhn(&digits)
            && digits.iter().any(|digit| *digit != digits[0])
        {
            return true;
        }
        index = cursor.max(index + 1);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_follow_live_items_only() {
        let mut h = History::default();
        h.observe("example".into());
        let id = h.entries[0].id;
        h.annotate(id, "demo".into()).unwrap();
        assert!(h.annotate(id, "password=very-secret-123".into()).is_err());
        assert!(h.annotate(id, "a".repeat(121)).is_err());
        h.observe("next".into());
        h.observe("example".into());
        assert_eq!(h.entries[0].note, "demo");
        h.clear();
        assert!(h.annotate(id, "expired".into()).is_err());
        assert!(!valid_files(&[]));
        assert!(!valid_files(&["relative".into()]));
    }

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

    #[test]
    fn pinning_survives_clear_and_capacity_pressure() {
        let mut history = History::default();
        history.observe("keep me".into());
        let pinned_id = history.entries[0].id;
        history.entries[0].pinned = true;
        for number in 0..40 {
            history.observe(format!("filler {number}"));
        }
        assert_eq!(history.entries.len(), CAPACITY);
        assert_eq!(
            history
                .entries
                .iter()
                .filter(|entry| entry.pinned)
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            vec![pinned_id]
        );
        history.clear();
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries[0].id, pinned_id);
        assert!(history.entries[0].pinned);
    }

    #[test]
    fn a_full_history_of_pins_refuses_new_entries_and_counts_them() {
        let mut history = History::default();
        for number in 0..CAPACITY {
            history.observe(format!("pinned {number}"));
            history.entries[0].pinned = true;
        }
        assert_eq!(history.entries.len(), CAPACITY);
        assert_eq!(history.snapshot().dropped, 0);
        history.observe("one more".into());
        assert_eq!(history.entries.len(), CAPACITY);
        assert_eq!(history.snapshot().dropped, 1);
        assert!(!history.entries.iter().any(|entry| entry.text == "one more"));
    }

    #[test]
    fn re_copying_pinned_text_keeps_the_pin_and_does_not_duplicate() {
        let mut history = History::default();
        history.observe("shared".into());
        history.entries[0].pinned = true;
        let pinned_id = history.entries[0].id;
        history.observe("other".into());
        history.observe("shared".into());
        assert_eq!(
            history
                .entries
                .iter()
                .filter(|entry| entry.text == "shared")
                .count(),
            1
        );
        let kept = history
            .entries
            .iter()
            .find(|entry| entry.id == pinned_id)
            .expect("pinned entry survives");
        assert!(kept.pinned);
    }

    #[test]
    fn sensitive_text_is_blocked_and_counted_once_per_copy() {
        let mut history = History::default();
        history.observe("AKIAFAKEEXAMPLE00000".into());
        assert!(history.entries.is_empty());
        assert_eq!(history.snapshot().blocked, 1);
        history.observe("AKIAFAKEEXAMPLE00000".into());
        assert_eq!(history.snapshot().blocked, 1);
        history.observe("a harmless note".into());
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.snapshot().blocked, 1);
    }

    #[test]
    fn sensitive_detection_covers_keys_tokens_jwt_passwords_and_cards() {
        assert!(looks_sensitive(
            "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----"
        ));
        assert!(looks_sensitive(
            "export GITHUB_TOKEN=ghp_0123456789abcdefghijklmnopqrstuvwxyz"
        ));
        assert!(looks_sensitive("sk-ant-api03-0123456789abcdefghijklmnop"));
        assert!(looks_sensitive("xoxb-0123456789-abcdefghijkl"));
        assert!(looks_sensitive(
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r"
        ));
        assert!(looks_sensitive("password: hunter2secret"));
        assert!(looks_sensitive("api_key = \"abcd1234efgh\""));
        assert!(looks_sensitive("4111 1111 1111 1111"));
        assert!(looks_sensitive("4111-1111-1111-1111"));
    }

    #[test]
    fn sensitive_detection_leaves_ordinary_text_alone() {
        assert!(!looks_sensitive("a harmless note"));
        assert!(!looks_sensitive("task-abcdefghijklmnopqrstuvwxyz012345"));
        assert!(!looks_sensitive("tokens: 5"));
        assert!(!looks_sensitive("password: ***"));
        assert!(!looks_sensitive("4111 1111 1111 1112"));
        assert!(!looks_sensitive("0000000000000000"));
        assert!(!looks_sensitive("20261212"));
        assert!(!looks_sensitive("eyJhbGciOiJIUzI1NiJ9"));
    }

    #[test]
    fn luhn_matches_only_valid_checksums() {
        assert!(luhn(&[4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]));
        assert!(!luhn(&[4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]));
    }

    #[test]
    fn shelf_paths_are_validated_before_any_process_is_spawned() {
        let root = std::env::temp_dir();
        let notes = root.join("notes.txt").to_string_lossy().into_owned();
        let path_a = root.join("a").to_string_lossy().into_owned();
        let path_b = root.join("b").to_string_lossy().into_owned();
        let gone = root
            .join("omni-island-does-not-exist-4f1c")
            .to_string_lossy()
            .into_owned();
        assert!(valid_path(&notes));
        assert!(!valid_path("notes.txt"));
        assert!(!valid_path(""));
        assert_eq!(
            join_paths(&[path_a.clone(), path_b.clone()]).unwrap(),
            format!("{path_a}\n{path_b}")
        );
        assert!(join_paths(&[]).is_err());
        assert!(join_paths(&["relative".to_string()]).is_err());
        let missing = open_one(&gone);
        assert!(missing.is_err());
        let report = open_all(&[gone]);
        assert_eq!(report.opened, 0);
        assert_eq!(report.failed.len(), 1);
    }

    #[cfg(feature = "clipboard-images")]
    #[test]
    fn image_boundaries() {
        let mib = 1024 * 1024;
        assert!(valid_image(4096, 2048, 32 * mib));
        assert!(!valid_image(4096, 2049, 4096 * 2049 * 4));
        assert!(!valid_image(usize::MAX, 2, 8));
        assert!(fits_history(5, 64 * mib, 32 * mib));
        assert!(!fits_history(5, 64 * mib + 4, 32 * mib));
        assert!(!fits_history(6, 24, 4));
    }

    #[cfg(feature = "clipboard-images")]
    #[test]
    fn images_keep_original_pixels_and_a_bounded_thumbnail() {
        let width = 400;
        let height = 200;
        let bytes: Vec<u8> = (0..width * height * 4)
            .map(|index| (index % 251) as u8)
            .collect();
        let digest = image_digest(width, height, &bytes);
        let mut history = History::default();
        history.observe_image(width, height, bytes.clone(), digest);
        assert_eq!(history.entries.len(), 1);
        let stored = history.entries[0].image.as_ref().expect("image stored");
        assert_eq!(stored.width, width);
        assert_eq!(stored.height, height);
        let restored = restore_pixels(stored);
        assert_eq!((restored.width, restored.height), (width, height));
        assert_eq!(restored.bytes.as_ref(), bytes.as_slice());
        assert!(stored.thumbnail.starts_with("data:image/png;base64,"));
        let view = history.snapshot();
        let entry = &view.entries[0];
        assert_eq!(entry.kind, "image");
        assert_eq!(entry.image.as_ref().expect("image view").width, width);
        assert!(view.image_support);
        // The same image again must not create a second entry.
        history.observe_image(width, height, bytes, digest);
        assert_eq!(history.entries.len(), 1);
    }

    #[cfg(feature = "clipboard-images")]
    #[test]
    fn image_budget_evicts_oldest_unpinned_image_and_keeps_pins() {
        let mut history = History::default();
        let make = |seed: u8| -> (usize, usize, Vec<u8>) {
            let width = 8;
            let height = 8;
            let bytes = vec![seed; width * height * 4];
            (width, height, bytes)
        };
        for seed in 0..MAX_IMAGES {
            let (width, height, bytes) = make(seed as u8);
            let digest = image_digest(width, height, &bytes);
            history.observe_image(width, height, bytes, digest);
        }
        assert_eq!(history.image_count(), MAX_IMAGES);
        let oldest = history
            .entries
            .iter()
            .rposition(|entry| entry.image.is_some())
            .expect("oldest image");
        history.entries[oldest].pinned = true;
        let (width, height, bytes) = make(200);
        let digest = image_digest(width, height, &bytes);
        history.observe_image(width, height, bytes, digest);
        assert_eq!(history.image_count(), MAX_IMAGES);
        assert!(history.entries.iter().any(|entry| entry.pinned));
        let tiny = vec![7u8; 2 * 2 * 4];
        assert!(thumbnail_data_url(2, 2, &tiny).is_some());
    }

    #[cfg(feature = "clipboard-images")]
    #[test]
    fn malformed_image_bytes_are_skipped_and_counted() {
        let mut history = History::default();
        let bytes = vec![1u8; 12];
        let digest = image_digest(4, 4, &bytes);
        history.observe_image(4, 4, bytes, digest);
        assert!(history.entries.is_empty());
        assert_eq!(history.snapshot().image_skipped, 1);
    }
}
