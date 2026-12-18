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

use crate::interaction::{FrontWindow, Presentation};
use windows::Win32::{
    Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST},
    UI::WindowsAndMessaging::*,
};

pub fn show_passive(window: &WebviewWindow) {
    if let Ok(handle) = window.hwnd() {
        unsafe {
            let _ = ShowWindow(HWND(handle.0), SW_SHOWNOACTIVATE);
        }
    }
}

pub fn refresh_display(window: &WebviewWindow, follow: bool) -> Option<f64> {
    let point = follow.then(|| window.cursor_position().ok()).flatten();
    let target = point
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let area = target.work_area();
    let scale = target.scale_factor();
    let width = (f64::from(super::WIDTH) * scale)
        .round()
        .min(area.size.width as f64) as u32;
    let size = tauri::PhysicalSize::new(width, (f64::from(super::HEIGHT) * scale).round() as u32);
    let position = tauri::PhysicalPosition::new(
        area.position.x + ((area.size.width - width) / 2) as i32,
        area.position.y,
    );
    // WM_DPICHANGED may resize the HWND as it crosses the monitor boundary.
    if window.outer_position().ok() != Some(position) {
        window.set_position(position).ok()?;
    }
    if window.inner_size().ok() != Some(size) {
        window.set_size(size).ok()?;
    }
    None
}

pub fn active_window(window: &WebviewWindow, mode: Mode) -> Option<FrontWindow> {
    if mode != Mode::Win32 {
        return None;
    }
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let own = pid == std::process::id();
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let mut rect = Default::default();
        let mut presentation = Presentation::Normal;
        if !own
            && hwnd != GetShellWindow()
            && hwnd != GetDesktopWindow()
            && monitor == MonitorFromWindow(HWND(window.hwnd().ok()?.0), MONITOR_DEFAULTTONEAREST)
            && GetMonitorInfoW(monitor, &mut info).as_bool()
            && GetWindowRect(hwnd, &mut rect).is_ok()
        {
            presentation =
                if IsZoomed(hwnd).as_bool() || (rect == info.rcWork && rect != info.rcMonitor) {
                    Presentation::Maximized
                } else if rect == info.rcMonitor {
                    Presentation::Fullscreen
                } else {
                    Presentation::Normal
                };
        }
        Some(FrontWindow {
            own,
            id: hwnd.0 as isize,
            presentation,
        })
    }
}

pub fn restore_focus(_: Mode, id: isize) {
    unsafe {
        let hwnd = HWND(id as *mut _);
        if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
            let _ = SetForegroundWindow(hwnd);
        }
    }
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

fn players() -> WinResult<Vec<MediaSession>> {
    let manager = Manager::RequestAsync()?.join()?;
    let sessions = manager.GetSessions()?;
    let mut all = Vec::new();
    for index in 0..sessions.Size()? {
        all.push(sessions.GetAt(index)?);
    }
    if let Some(current) = manager.GetCurrentSession().ok().and_then(|s| s.SourceAppUserModelId().ok()) {
        all.sort_by_key(|p| p.SourceAppUserModelId().ok().as_ref() != Some(&current));
    }
    Ok(all)
}

// AUMIDs can be shared by several tabs. Never control an ambiguous source.
fn selected(id: &str) -> WinResult<Option<MediaSession>> {
    let mut found = None;
    for player in players()? {
        if player.SourceAppUserModelId()?.to_string() == id {
            if found.is_some() { return Ok(None); }
            found = Some(player);
        }
    }
    Ok(found)
}

fn snapshot(player: &MediaSession) -> WinResult<Option<Session>> {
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
        track_id: None,
        instance: None,
        id,
        title,
        artist: media.Artist()?.to_string(),
        playing,
        seconds,
        duration,
        seek: controls.IsPlaybackPositionEnabled()?,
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

pub fn media_snapshot(_: bool) -> Result<Vec<Session>, String> {
    let _runtime = Runtime::enter().map_err(|_| "Windows Runtime")?;
    let players = players().map_err(|_| "Windows media sessions")?;
    let mut sessions = Vec::new();
    for player in &players {
        if let Ok(Some(session)) = snapshot(player) {
            if players.iter().filter(|p| p.SourceAppUserModelId().is_ok_and(|x| x.to_string() == session.id)).count() == 1 {
                sessions.push(session);
            }
        }
    }
    Ok(sessions)
}

pub fn media_control(expected: &Session, action: Control) -> Result<(), String> {
    let id = expected.id.as_str();
    let control = || -> WinResult<bool> {
        let _runtime = Runtime::enter()?;
        let Some(player) = selected(id)? else {
            return Ok(false);
        };
        if !snapshot(&player)?.is_some_and(|s| s.matches(expected) && s.playing == expected.playing) {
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

pub fn media_seek(expected: &Session, seconds: f64) -> Result<(), String> {
    let id = expected.id.as_str();
    let seek = || -> WinResult<bool> {
        let _runtime = Runtime::enter()?;
        let Some(player) = selected(id)? else {
            return Ok(false);
        };
        if !snapshot(&player)?.is_some_and(|s| s.matches(expected))
            || !player
                .GetPlaybackInfo()?
                .Controls()?
                .IsPlaybackPositionEnabled()?
        {
            return Ok(false);
        }
        let start = player.GetTimelineProperties()?.StartTime()?.Duration;
        player
            .TryChangePlaybackPositionAsync(start.saturating_add((seconds * 10_000_000.) as i64))?
            .join()
    };
    match seek() {
        Ok(true) => Ok(()),
        _ => Err("播放器无法跳转".into()),
    }
}

pub fn media_artwork(id: &str) -> Option<Vec<u8>> {
    use windows::Storage::Streams::DataReader;
    let _runtime = Runtime::enter().ok()?;
    let player = selected(id).ok()??;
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

use super::hud::{percent, send, Hud, Icon};
use windows::Win32::{
    Media::Audio::{
        eMultimedia, eRender, Endpoints::IAudioEndpointVolume, IMMDeviceEnumerator,
        MMDeviceEnumerator,
    },
    System::{
        Com::*,
        Variant::{VARIANT, VT_UI1},
        Wmi::*,
    },
};

fn endpoint(devices: &IMMDeviceEnumerator) -> WinResult<(String, Hud)> {
    unsafe {
        let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
        let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
        let muted = volume.GetMute()?.as_bool();
        let value = if muted {
            0
        } else {
            percent(volume.GetMasterVolumeLevelScalar()?).ok_or_else(windows::core::Error::empty)?
        };
        use windows::Win32::Media::Audio::{
            DigitalAudioDisplayDevice, Headphones, Headset, PKEY_AudioEndpoint_FormFactor,
        };
        let form = device
            .OpenPropertyStore(STGM_READ)
            .and_then(|store| store.GetValue(&PKEY_AudioEndpoint_FormFactor))
            .and_then(|value| u32::try_from(&value))
            .ok();
        let icon = match form {
            Some(f) if f == Headphones.0 as u32 || f == Headset.0 as u32 => Icon::Headphones,
            Some(f) if f == DigitalAudioDisplayDevice.0 as u32 => Icon::Display,
            _ => Icon::Speaker,
        };
        let ptr = device.GetId()?;
        let id = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        Ok((
            id?,
            Hud {
                percent: value,
                label: if muted { "静音" } else { "音量" },
                icon,
            },
        ))
    }
}

// WMI sends actual brightness changes for panels with a brightness provider.
// A missing provider never produces an initial or synthetic level.
fn brightness_events(app: &tauri::AppHandle) -> WinResult<()> {
    use windows::core::{w, BSTR};
    unsafe {
        let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;
        let empty = BSTR::new();
        let services = locator.ConnectServer(
            &BSTR::from(r"ROOT\WMI"),
            &empty,
            &empty,
            &empty,
            0,
            &empty,
            None,
        )?;
        CoSetProxyBlanket(
            &services,
            10,
            0,
            None,
            RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
        )?;
        let events = services.ExecNotificationQuery(
            &BSTR::from("WQL"),
            &BSTR::from("SELECT * FROM WmiMonitorBrightnessEvent"),
            WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY,
            None,
        )?;
        loop {
            let mut items = [None];
            let mut count = 0;
            events.Next(-1, &mut items, &mut count).ok()?;
            let Some(event) = items[0].take() else {
                return Ok(());
            };
            let mut data = VARIANT::default();
            event.Get(w!("Brightness"), 0, &mut data, None, None)?;
            if data.Anonymous.Anonymous.vt == VT_UI1 {
                let value = data.Anonymous.Anonymous.Anonymous.bVal;
                if value <= 100 {
                    send(
                        app,
                        Hud {
                            percent: value,
                            label: "亮度",
                            icon: Icon::Sun,
                        },
                    );
                }
            }
        }
    }
}

pub fn monitor_hud(app: tauri::AppHandle) {
    use std::{thread, time::Duration};
    let display = app.clone();
    thread::spawn(move || {
        let Ok(_runtime) = Runtime::enter() else {
            return;
        };
        loop {
            let _ = brightness_events(&display);
            thread::sleep(Duration::from_secs(60));
        }
    });
    thread::spawn(move || {
        let Ok(_runtime) = Runtime::enter() else {
            return;
        };
        let mut previous = None;
        loop {
            let devices: WinResult<IMMDeviceEnumerator> =
                unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) };
            if let Ok(devices) = devices {
                while let Ok(next) = endpoint(&devices) {
                    if previous.as_ref().is_some_and(|last| last != &next) {
                        send(&app, next.1);
                    }
                    previous = Some(next);
                    thread::sleep(Duration::from_millis(350));
                }
            }
            previous = None;
            thread::sleep(Duration::from_secs(3));
        }
    });
}
