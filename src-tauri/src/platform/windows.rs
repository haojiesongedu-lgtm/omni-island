use super::{position_floating, Mode, Shape};
use crate::media::{Control, Session};
use tauri::WebviewWindow;
use windows::{
    core::Result as WinResult,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as MediaSession,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Playback,
    },
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn},
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    },
};

pub fn initialize(window: &WebviewWindow) -> Option<Mode> {
    window.hwnd().ok()?;
    position_floating(window).ok()?;
    let width = f64::from(window.inner_size().ok()?.width) / window.scale_factor().ok()?;
    set_shape(
        window,
        Mode::Win32,
        Shape::compact(Mode::Win32, width),
        false,
    )
    .then_some(Mode::Win32)
}

pub fn set_shape(window: &WebviewWindow, _mode: Mode, shape: Shape, passthrough: bool) -> bool {
    if window.set_ignore_cursor_events(passthrough).is_err() {
        return false;
    }
    let (Ok(handle), Ok(scale)) = (window.hwnd(), window.scale_factor()) else {
        return false;
    };
    let px = |value: f64| (value * scale).round() as i32;
    // SetWindowRgn owns the region on success. On failure we still own it.
    unsafe {
        let region = CreateRoundRectRgn(
            px(shape.x),
            px(shape.y),
            px(shape.x + shape.width),
            px(shape.y + shape.height),
            px(shape.bottom_radius * 2.0),
            px(shape.bottom_radius * 2.0),
        );
        if region.is_invalid() {
            return false;
        }
        if SetWindowRgn(HWND(handle.0), Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return false;
        }
    }
    true
}

struct Runtime;

impl Runtime {
    fn enter() -> WinResult<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn current() -> WinResult<Option<MediaSession>> {
    let manager = Manager::RequestAsync()?.join()?;
    Ok(manager.GetCurrentSession().ok())
}

fn snapshot() -> WinResult<Option<Session>> {
    let _runtime = Runtime::enter()?;
    let Some(player) = current()? else {
        return Ok(None);
    };
    let media = player.TryGetMediaPropertiesAsync()?.join()?;
    let title = media.Title()?.to_string();
    let info = player.GetPlaybackInfo()?;
    let status = info.PlaybackStatus()?;
    if title.is_empty() || status == Playback::Stopped || status == Playback::Closed {
        return Ok(None);
    }
    let playing = status == Playback::Playing;
    let controls = info.Controls()?;
    let timeline = player.GetTimelineProperties().ok();
    let duration = timeline
        .as_ref()
        .and_then(|item| {
            Some(
                (item.EndTime().ok()?.Duration - item.StartTime().ok()?.Duration) as f64
                    / 10_000_000.0,
            )
        })
        .filter(|seconds| *seconds > 0.0);
    let seconds = timeline.and_then(|item| {
        Some(
            (item.Position().ok()?.Duration - item.StartTime().ok()?.Duration) as f64
                / 10_000_000.0,
        )
    });
    let id = player.SourceAppUserModelId()?.to_string();
    Ok(Some(Session {
        source: id.clone(),
        id,
        title,
        artist: media.Artist()?.to_string(),
        playing,
        seconds,
        duration,
        previous: controls.IsPreviousEnabled()?,
        toggle: controls.IsPlayPauseToggleEnabled()?
            || if playing {
                controls.IsPauseEnabled()?
            } else {
                controls.IsPlayEnabled()?
            },
        next: controls.IsNextEnabled()?,
    }))
}

pub fn media_snapshot() -> Result<Option<Session>, String> {
    snapshot().map_err(|_| "Windows 媒体会话接口暂不可用".into())
}

pub fn media_control(id: &str, action: Control) -> Result<(), String> {
    let control = || -> WinResult<bool> {
        let _runtime = Runtime::enter()?;
        let Some(player) = current()? else {
            return Ok(false);
        };
        if player.SourceAppUserModelId()?.to_string() != id {
            return Ok(false);
        }
        let info = player.GetPlaybackInfo()?;
        let operation = match action {
            Control::Previous => player.TrySkipPreviousAsync()?,
            Control::Toggle if info.Controls()?.IsPlayPauseToggleEnabled()? => {
                player.TryTogglePlayPauseAsync()?
            }
            Control::Toggle if info.PlaybackStatus()? == Playback::Playing => {
                player.TryPauseAsync()?
            }
            Control::Toggle => player.TryPlayAsync()?,
            Control::Next => player.TrySkipNextAsync()?,
        };
        operation.join()
    };
    match control() {
        Ok(true) => Ok(()),
        _ => Err("播放器未执行该操作，或会话已切换".into()),
    }
}

pub fn media_artwork(id: &str) -> Option<Vec<u8>> {
    use windows::Storage::Streams::DataReader;
    let _runtime = Runtime::enter().ok()?;
    let player = current().ok()??;
    if player.SourceAppUserModelId().ok()?.to_string() != id {
        return None;
    }
    let properties = player.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let stream = properties
        .Thumbnail()
        .ok()?
        .OpenReadAsync()
        .ok()?
        .join()
        .ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > crate::media::ARTWORK_LIMIT {
        return None;
    }
    let input = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    reader.LoadAsync(size as u32).ok()?.join().ok()?;
    let mut bytes = vec![0; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    Some(bytes)
}
