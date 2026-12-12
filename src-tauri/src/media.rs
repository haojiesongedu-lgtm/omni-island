use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub source: String,
    pub playing: bool,
    pub seconds: Option<f64>,
    pub duration: Option<f64>,
    pub seek: bool,
    pub previous: bool,
    pub toggle: bool,
    pub next: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Previous,
    Toggle,
    Next,
}

#[tauri::command]
pub async fn media_snapshot() -> Result<Option<Session>, String> {
    tauri::async_runtime::spawn_blocking(crate::platform::media_snapshot)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn media_control(id: String, action: Control) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::platform::media_control(&id, action))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn media_seek(id: String, seconds: f64) -> Result<(), String> {
    if !seconds.is_finite() || !(0.0..=i32::MAX as f64).contains(&seconds) {
        return Err("Invalid playback position".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::platform::media_seek(&id, seconds))
        .await
        .map_err(|error| error.to_string())?
}

pub const ARTWORK_LIMIT: u64 = 4 * 1024 * 1024;

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn bounded_bytes(reader: impl std::io::Read, limit: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn thumbnail(bytes: Vec<u8>) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use image::{ImageFormat, ImageReader, Limits};
    use std::io::Cursor;

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let cover = reader.decode().ok()?.thumbnail(224, 224).into_rgb8();
    let mut output = Cursor::new(Vec::new());
    cover.write_to(&mut output, ImageFormat::Jpeg).ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(output.into_inner())
    ))
}

#[tauri::command]
pub async fn media_artwork(id: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::platform::media_artwork(&id).and_then(thumbnail)
    })
    .await
    .ok()
    .flatten()
}
