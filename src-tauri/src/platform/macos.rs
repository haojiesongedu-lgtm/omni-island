use super::{Mode, Shape};
use crate::interaction::{FrontWindow, Pointer, Presentation};
use crate::media::{Control, Session};
use objc2::runtime::NSObjectProtocol;
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSEvent, NSEventMask, NSRunningApplication,
    NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior, NSWorkspace,
};
use objc2_foundation::{NSProcessInfo, NSString};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, WebviewWindow};

static LAST_HOVERED: AtomicBool = AtomicBool::new(false);

pub fn initialize(window: &WebviewWindow) -> Option<Mode> {
    let ptr = window.ns_window().ok()?;
    // The Tauri main window owns this object and this function runs on AppKit's main thread.
    let native = unsafe { &*ptr.cast::<NSWindow>() };
    native.setLevel(NSStatusWindowLevel);
    native.setHidesOnDeactivate(false);
    let mut behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
        | NSWindowCollectionBehavior::FullScreenAuxiliary;
    if NSProcessInfo::processInfo()
        .operatingSystemVersion()
        .majorVersion
        >= 13
    {
        behavior |= NSWindowCollectionBehavior::CanJoinAllApplications;
    }
    native.setCollectionBehavior(behavior);
    pin_to_top(native)?;
    native.setIgnoresMouseEvents(true);
    Some(Mode::MacTop)
}

fn pin_to_top(native: &NSWindow) -> Option<()> {
    let screen = native
        .screen()
        .or_else(|| NSScreen::mainScreen(MainThreadMarker::new()?))?;
    let screen_frame = screen.frame();
    let frame = native.frame();
    let mut origin = screen_frame.origin;
    origin.x += (screen_frame.size.width - frame.size.width) / 2.0;
    origin.y += screen_frame.size.height - frame.size.height;
    if (frame.origin.x - origin.x).abs() > 0.5 || (frame.origin.y - origin.y).abs() > 0.5 {
        native.setFrameOrigin(origin);
    }
    Some(())
}

pub fn observe_mouse_motion(window: WebviewWindow) {
    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject};
    use std::{cell::RefCell, ptr::NonNull};

    let mask = NSEventMask::LeftMouseDown
        | NSEventMask::RightMouseDown
        | NSEventMask::OtherMouseDown
        | NSEventMask::MouseMoved
        | NSEventMask::LeftMouseDragged
        | NSEventMask::RightMouseDragged
        | NSEventMask::OtherMouseDragged;
    let global_window = window.clone();
    let global = RcBlock::new(move |event: NonNull<NSEvent>| {
        if MainThreadMarker::new().is_some() {
            if matches!(
                unsafe { event.as_ref() }.r#type(),
                objc2_app_kit::NSEventType::LeftMouseDown
                    | objc2_app_kit::NSEventType::RightMouseDown
                    | objc2_app_kit::NSEventType::OtherMouseDown
            ) {
                crate::interaction::mouse_down(&global_window);
            }
            crate::interaction::apply_shape(&global_window);
        }
    });
    let local = RcBlock::new(move |event: NonNull<NSEvent>| {
        crate::interaction::apply_shape(&window);
        event.as_ptr()
    });
    // Hold monitor tokens on the AppKit main thread for the application's lifetime.
    thread_local! {
        static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
    }
    MONITORS.with(|monitors| {
        let mut monitors = monitors.borrow_mut();
        monitors.extend(NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
            mask, &global,
        ));
        monitors
            .extend(unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) });
    });
}

pub fn show_passive(window: &WebviewWindow) {
    if let Ok(ptr) = window.ns_window() {
        let native = unsafe { &*ptr.cast::<NSWindow>() };
        if !native.isMiniaturized() {
            native.orderFrontRegardless();
        }
    }
}

pub fn notch_width(window: &WebviewWindow) -> Option<f64> {
    let ptr = window.ns_window().ok()?;
    let native = unsafe { &*ptr.cast::<NSWindow>() };
    let screen = native
        .screen()
        .or_else(|| NSScreen::mainScreen(MainThreadMarker::new()?))?;
    let left = screen.auxiliaryTopLeftArea();
    let right = screen.auxiliaryTopRightArea();
    (left.size.width > 0.0 && right.size.width > 0.0)
        .then_some(right.origin.x - (left.origin.x + left.size.width))
}

pub fn set_shape(window: &WebviewWindow, _mode: Mode, shape: Shape, passthrough: bool) -> bool {
    let Ok(ptr) = window.ns_window() else {
        return false;
    };
    // The caller dispatches this to the AppKit main queue.
    let native = unsafe { &*ptr.cast::<NSWindow>() };
    if !native.isVisible() {
        return true;
    }
    // AppKit can move a window into the safe area when foregrounding it or opening a panel.
    // Leave modal positioning to AppKit and restore the top anchor after the panel closes.
    if let Some(main) = MainThreadMarker::new() {
        if native.attachedSheet().is_none()
            && NSApplication::sharedApplication(main)
                .modalWindow()
                .is_none()
        {
            pin_to_top(native);
        }
    }
    let location = native.mouseLocationOutsideOfEventStream();
    let over_island =
        !passthrough && shape.contains(location.x, native.frame().size.height - location.y);
    let ignoring = native.ignoresMouseEvents();
    if ignoring == over_island {
        native.setIgnoresMouseEvents(!over_island);
    }
    let prev = LAST_HOVERED.swap(over_island, Ordering::Relaxed);
    if prev != over_island {
        let _ = window.emit("island-hover", over_island);
    }
    true
}

struct Player {
    id: &'static str,
    name: &'static str,
    duration: &'static str,
}

const PLAYERS: [Player; 2] = [
    Player {
        id: "com.apple.Music",
        name: "Apple Music",
        duration: "duration of current track",
    },
    Player {
        id: "com.spotify.client",
        name: "Spotify",
        duration: "(duration of current track) / 1000",
    },
];

fn script(code: &str) -> Result<String, String> {
    let output = Command::new("/usr/bin/osascript")
        .args(["-e", code])
        .output()
        .map_err(|_| "无法启动 macOS 媒体接口".to_string())?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(if error.contains("-1743") {
            "自动化权限被拒绝，请在系统设置中允许 OmniIsland 控制播放器".into()
        } else {
            "播放器暂未响应，请确认播放器中已有曲目".into()
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end_matches('\n')
        .into())
}

fn instance(id: &str, interactive: bool) -> Option<String> {
    extern "C" { fn oi_media_allowed(pid: i32) -> bool; }
    let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id));
    if apps.len() != 1 { return None; }
    let pid = apps.firstObject()?.processIdentifier();
    (interactive || unsafe { oi_media_allowed(pid) }).then(|| pid.to_string())
}

pub fn music_allowed() -> bool {
    instance("com.apple.Music", false).is_some()
}

fn query(player: &Player, interactive: bool) -> Result<Option<Session>, String> {
    let id = player.id;
    let Some(pid) = instance(id, interactive) else { return Ok(None) };
    let duration = player.duration;
    let identity = if id == "com.apple.Music" { "persistent ID" } else { "id" };
    let response = script(&format!(
        r#"with timeout of 4 seconds
            if application id "{id}" is not running then return ""
            tell application id "{id}"
                if player state is stopped then return ""
                set delim to ASCII character 31
                return (name of current track as text) & delim & (artist of current track as text) & delim & (player state as text) & delim & (player position as text) & delim & ({duration} as text) & delim & ({identity} of current track as text)
            end tell
        end timeout"#
    ))?;
    if response.is_empty() {
        return Ok(None);
    }
    let fields: Vec<_> = response.split('\x1f').collect();
    let [title, artist, state, position, duration, track] = fields.as_slice() else {
        return Err("无法解析播放器状态".into());
    };
    Ok(Some(Session {
        id: id.into(),
        track_id: Some((*track).into()),
        instance: Some(pid),
        title: (*title).into(),
        artist: (*artist).into(),
        source: player.name.into(),
        playing: *state == "playing",
        seconds: position.replace(',', ".").parse().ok(),
        duration: duration.replace(',', ".").parse().ok(),
        seek: true,
        previous: true,
        toggle: true,
        next: true,
    }))
}

pub fn media_snapshot(interactive: bool) -> Result<Vec<Session>, String> {
    let mut sessions = Vec::new();
    let mut error = None;
    for player in &PLAYERS {
        match query(player, interactive) {
            Ok(Some(session)) => sessions.push(session),
            Err(message) => error = Some(message),
            _ => {}
        }
    }
    if sessions.is_empty() {
        if let Some(e) = error { return Err(e); }
    }
    Ok(sessions)
}

fn guarded(expected: &Session, verb: &str) -> Result<(), String> {
    let player = PLAYERS.iter().find(|p| p.id == expected.id).ok_or("track-changed")?;
    let id = player.id;
    let identity = if id == "com.apple.Music" { "persistent ID" } else { "id" };
    let current = query(player, false)?.ok_or("track-changed")?;
    if !current.matches(expected) || current.playing != expected.playing { return Err("track-changed".into()); }
    let track = current.track_id.filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b":_-".contains(&b))).ok_or("track-changed")?;
    let response = script(&format!(r#"with timeout of 4 seconds
        if application id "{id}" is not running then return "gone"
        tell application id "{id}"
            if ({identity} of current track as text) is not "{track}" then return "gone"
            {verb}
            return "ok"
        end tell
    end timeout"#))?;
    if response == "ok" { Ok(()) } else { Err("track-changed".into()) }
}

pub fn media_control(expected: &Session, action: Control) -> Result<(), String> {
    guarded(expected, match action {
        Control::Previous => "previous track",
        Control::Toggle => "playpause",
        Control::Next => "next track",
    })
}

pub fn media_seek(expected: &Session, seconds: f64) -> Result<(), String> {
    guarded(expected, &format!("set player position to {}", seconds.round() as i32))
}

pub fn media_artwork(id: &str) -> Option<Vec<u8>> {
    use crate::media::{bounded_bytes, ARTWORK_LIMIT};
    use std::process::Stdio;

    // Music exposes local artwork bytes. Spotify only exposes an artwork URL.
    if id != "com.apple.Music" || !music_allowed() {
        return None;
    }
    let code = r#"with timeout of 4 seconds
        if application id "com.apple.Music" is not running then return ""
        tell application id "com.apple.Music"
            return raw data of artwork 1 of current track
        end tell
    end timeout"#;
    let mut process = Command::new("/usr/bin/osascript")
        .args(["-s", "s", "-e", code])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let bytes = process
        .stdout
        .take()
        .and_then(|out| bounded_bytes(out, ARTWORK_LIMIT * 2 + 64));
    if bytes.is_none() {
        let _ = process.kill();
    }
    if !process.wait().ok()?.success() {
        return None;
    }
    let bytes = bytes?;
    let text = std::str::from_utf8(&bytes).ok()?.trim();
    let hex = text.strip_prefix("«data ")?.strip_suffix('»')?.get(4..)?;
    if hex.len() % 2 != 0 || hex.len() > ARTWORK_LIMIT as usize * 2 || !hex.is_ascii() {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

pub fn pointer(window: &WebviewWindow, _mode: Mode, shape: Shape) -> Option<Pointer> {
    let native = unsafe { &*window.ns_window().ok()?.cast::<NSWindow>() };
    let position = native.mouseLocationOutsideOfEventStream();
    Some(Pointer {
        inside: shape.contains(position.x, native.frame().size.height - position.y),
    })
}

pub fn active_window(window: &WebviewWindow, _mode: Mode) -> Option<FrontWindow> {
    let pid = NSWorkspace::sharedWorkspace()
        .frontmostApplication()?
        .processIdentifier();
    let own = pid as u32 == std::process::id();
    let presentation = if own {
        Presentation::Normal
    } else {
        presentation(window, pid).unwrap_or_default()
    };
    Some(FrontWindow {
        id: pid as isize,
        own,
        presentation,
    })
}

fn presentation(window: &WebviewWindow, pid: i32) -> Option<Presentation> {
    use core_foundation::{
        array::CFArray,
        base::{CFType, TCFType},
        dictionary::CFDictionary,
        number::CFNumber,
        string::CFString,
    };
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
        kCGWindowListOptionOnScreenOnly,
    };

    let native = unsafe { &*window.ns_window().ok()?.cast::<NSWindow>() };
    let screen = native.screen()?;
    let primary = NSScreen::screens(MainThreadMarker::new()?).firstObject()?;
    let top = primary.frame().origin.y + primary.frame().size.height;
    let raw = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )?;
    type Dictionary = CFDictionary<CFString, CFType>;
    // CGWindowListCopyWindowInfo returns dictionaries keyed by CFString.
    let windows = unsafe { CFArray::<Dictionary>::wrap_under_get_rule(raw.as_concrete_TypeRef()) };
    let number = |record: &Dictionary, name| {
        record
            .find(CFString::new(name))?
            .downcast::<CFNumber>()?
            .to_f64()
    };
    for item in windows.iter() {
        if number(&item, "kCGWindowOwnerPID") != Some(f64::from(pid))
            || number(&item, "kCGWindowLayer") != Some(0.0)
        {
            continue;
        }
        let Some(bounds) = item
            .find(CFString::new("kCGWindowBounds"))
            .and_then(|bounds| bounds.downcast::<CFDictionary>())
            .map(|bounds| unsafe { Dictionary::wrap_under_get_rule(bounds.as_concrete_TypeRef()) })
        else {
            continue;
        };
        let (x, y, width, height) = (
            number(&bounds, "X")?,
            number(&bounds, "Y")?,
            number(&bounds, "Width")?,
            number(&bounds, "Height")?,
        );
        if width < 200.0 || height < 100.0 {
            continue;
        }
        let rect = |frame: objc2_foundation::NSRect| {
            [
                frame.origin.x,
                top - frame.origin.y - frame.size.height,
                frame.size.width,
                frame.size.height,
            ]
        };
        let full = rect(screen.frame());
        let work = rect(screen.visibleFrame());
        return Some(classify_frame(
            [x, y, width, height],
            full,
            work,
            screen.safeAreaInsets().top,
        ));
    }
    Some(Presentation::Normal)
}

fn classify_frame(actual: [f64; 4], full: [f64; 4], work: [f64; 4], safe_top: f64) -> Presentation {
    let matches = |frame: [f64; 4]| {
        actual
            .into_iter()
            .zip(frame)
            .all(|(actual, expected)| (actual - expected).abs() <= 3.0)
    };
    // Full-screen Space content on notched displays can start below the camera cutout.
    let safe_full = [full[0], full[1] + safe_top, full[2], full[3] - safe_top];
    if matches(full) || (safe_top > 0.0 && matches(safe_full)) {
        Presentation::Fullscreen
    } else if matches(work) {
        Presentation::Maximized
    } else {
        Presentation::Normal
    }
}

#[cfg(test)]
mod presentation_tests {
    use super::*;

    #[test]
    fn full_screen_uses_full_or_camera_safe_display_bounds() {
        assert_eq!(
            classify_frame(
                [0., 33., 1470., 923.],
                [0., 0., 1470., 956.],
                [0., 33., 1470., 833.],
                32.,
            ),
            Presentation::Fullscreen
        );
        assert_eq!(
            classify_frame(
                [0., 33., 1470., 833.],
                [0., 0., 1470., 956.],
                [0., 33., 1470., 833.],
                32.,
            ),
            Presentation::Maximized
        );
        assert_eq!(
            classify_frame(
                [1470., 0., 1920., 1080.],
                [1470., 0., 1920., 1080.],
                [1470., 24., 1920., 1000.],
                0.,
            ),
            Presentation::Fullscreen
        );
    }
}

pub fn restore_focus(_mode: Mode, id: isize) {
    let Some(previous) = NSRunningApplication::runningApplicationWithProcessIdentifier(id as i32)
    else {
        return;
    };
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    let application = NSApplication::sharedApplication(main);
    if application.respondsToSelector(sel!(yieldActivationToApplication:)) {
        application.yieldActivationToApplication(&previous);
    }
    let _ = previous.activateWithOptions(NSApplicationActivationOptions::empty());
}

pub fn refresh_display(window: &WebviewWindow, follow: bool) -> Option<f64> {
    let native = unsafe { &*window.ns_window().ok()?.cast::<NSWindow>() };
    let position = NSEvent::mouseLocation();
    let main = MainThreadMarker::new()?;
    let screens = NSScreen::screens(main);
    let target = screens.iter().find(|screen| {
        let rect = screen.frame();
        position.x >= rect.origin.x
            && position.x < rect.origin.x + rect.size.width
            && position.y >= rect.origin.y
            && position.y < rect.origin.y + rect.size.height
    });
    let target = if follow {
        target.or_else(|| native.screen())
    } else {
        native.screen().or(target)
    }
    .or_else(|| screens.firstObject())?;
    let frame = target.frame();
    let width = frame.size.width.clamp(260.0, f64::from(super::WIDTH));
    let mut size = native.frame().size;
    if (size.width - width).abs() > 0.5 {
        size.width = width;
        native.setContentSize(size);
    }
    let mut origin = frame.origin;
    origin.x += (frame.size.width - size.width) / 2.0;
    origin.y += frame.size.height - size.height;
    let current = native.frame().origin;
    if (current.x - origin.x).abs() > 0.5 || (current.y - origin.y).abs() > 0.5 {
        native.setFrameOrigin(origin);
    }
    let left = target.auxiliaryTopLeftArea();
    let right = target.auxiliaryTopRightArea();
    Some(if left.size.width > 0.0 && right.size.width > 0.0 {
        right.origin.x - left.origin.x - left.size.width
    } else {
        0.0
    })
}
