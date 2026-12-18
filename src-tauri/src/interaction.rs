use crate::{platform, Overlay};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub fn trace(args: std::fmt::Arguments<'_>) {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *ENABLED.get_or_init(|| std::env::var_os("OMNIISLAND_TRACE").is_some()) {
        eprintln!("{args}");
    }
}

#[derive(Debug, Default, PartialEq, Eq, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Presentation {
    #[default]
    Normal,
    Maximized,
    Fullscreen,
}

pub struct FrontWindow {
    pub id: isize,
    pub own: bool,
    pub presentation: Presentation,
}

#[cfg(target_os = "macos")]
pub struct Pointer {
    pub inside: bool,
}

#[derive(Debug, Default, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    #[default]
    Hover,
    Click,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub trigger: Trigger,
    pub passthrough: bool,
    pub avoid_fullscreen: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            trigger: Trigger::Hover,
            passthrough: false,
            avoid_fullscreen: true,
        }
    }
}

#[derive(Default)]
pub struct State {
    last_passthrough: bool,
    prefs: Preferences,
    expanded: bool,
    busy: bool,
    detail: bool,
    engaged: bool,
    auto_hidden: bool,
    ready: bool,
    last_target: Option<isize>,
    presentation: Presentation,
    last_sample: Option<Instant>,
    manual_hidden: bool,
}

impl State {
    fn should_hide(&self) -> bool {
        self.prefs.avoid_fullscreen
            && self.presentation == Presentation::Fullscreen
            && !self.engaged
            && !self.busy
    }

    pub fn passthrough(&self) -> bool {
        self.prefs.passthrough && !self.expanded && !self.engaged
    }
}

pub struct ShortcutAccess {
    installed: bool,
    registered: Mutex<Option<Shortcut>>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShortcutChoice {
    ShiftSpace,
    AltSpace,
    Off,
}

fn combo(choice: ShortcutChoice) -> Option<Shortcut> {
    let command = if cfg!(target_os = "macos") {
        Modifiers::META
    } else {
        Modifiers::CONTROL
    };
    let modifiers = match choice {
        ShortcutChoice::ShiftSpace => command | Modifiers::SHIFT,
        ShortcutChoice::AltSpace => Modifiers::ALT | Modifiers::SHIFT,
        ShortcutChoice::Off => return None,
    };
    Some(Shortcut::new(Some(modifiers), Code::Space))
}

pub fn install_shortcut(app: &AppHandle, native_mode: platform::Mode) {
    let installed = native_mode.global_shortcut()
        && app
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _, event| {
                        if event.state == ShortcutState::Pressed {
                            let handle = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                if let Some(window) = handle.get_webview_window("main") {
                                    toggle(&window);
                                }
                            });
                        }
                    })
                    .build(),
            )
            .is_ok();
    app.manage(ShortcutAccess {
        installed,
        registered: Mutex::new(None),
    });
}

#[tauri::command]
pub async fn configure_shortcut(app: AppHandle, choice: ShortcutChoice) -> Result<bool, String> {
    let access = app.state::<ShortcutAccess>();
    let next = combo(choice);
    if !access.installed {
        return Ok(false);
    }
    let mut current = access
        .registered
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if *current == next {
        return Ok(next.is_some());
    }
    let shortcuts = app.global_shortcut();
    if let Some(shortcut) = next {
        shortcuts
            .register(shortcut)
            .map_err(|_| "该全局快捷键不可用或已被占用")?;
    }
    if let Some(old) = *current {
        if let Err(error) = shortcuts.unregister(old) {
            if let Some(new) = next {
                let _ = shortcuts.unregister(new);
            }
            return Err(error.to_string());
        }
    }
    *current = next;
    trace(format_args!(
        "global shortcut registered={}",
        next.is_some()
    ));
    Ok(next.is_some())
}

pub fn mark_ready(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    overlay
        .interaction
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .ready = true;
    poll(window);
    if !overlay
        .interaction
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .auto_hidden
    {
        platform::show_passive(window);
        apply_shape(window);
    }
}

#[tauri::command]
pub fn window_interaction(
    window: WebviewWindow,
    prefs: Preferences,
    expanded: bool,
    busy: bool,
    detail: Option<bool>,
) -> Result<(), String> {
    dispatch(&window, move |window| {
        let overlay = window.state::<Overlay>();
        {
            let mut state = overlay
                .interaction
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            state.prefs = prefs;
            state.expanded = expanded;
            state.busy = busy;
            state.detail = detail.unwrap_or(false);
        }
        apply_shape(window);
        poll(window);
    })
}

#[tauri::command]
pub fn window_engage(window: WebviewWindow) -> Result<(), String> {
    dispatch(&window, engage)
}

#[tauri::command]
pub fn window_release(window: WebviewWindow, keep_expanded: Option<bool>) -> Result<(), String> {
    dispatch(&window, move |window| {
        release_focus(window, keep_expanded.unwrap_or(false))
    })
}

fn dispatch(
    window: &WebviewWindow,
    action: impl FnOnce(&WebviewWindow) + Send + 'static,
) -> Result<(), String> {
    let main = window.clone();
    window
        .run_on_main_thread(move || action(&main))
        .map_err(|error| error.to_string())
}

pub fn engage(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    let front = platform::active_window(window, overlay.mode);
    if let Some(front) = front.as_ref().filter(|f| !f.own) {
        crate::transfer::capture(front.id);
    }
    {
        let mut state = overlay
            .interaction
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(front) = front.filter(|front| !front.own) {
            state.last_target = (front.id != 0).then_some(front.id);
        }
        state.engaged = true;
        state.expanded = true;
        state.auto_hidden = false;
        state.manual_hidden = false;
    }
    trace(format_args!("explicit panel focus"));
    apply_shape(window);
    crate::show(window);
    let _ = window.emit("island-visibility", true);
    platform::show_passive(window);
}

pub fn hide_manually(window: &WebviewWindow) {
    window
        .state::<Overlay>()
        .interaction
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .manual_hidden = true;
    release(window);
    let _ = window.hide();
    let _ = window.emit("island-visibility", false);
    let _ = window.emit("island-request", "close");
}

pub fn release(window: &WebviewWindow) {
    release_focus(window, false);
}

fn release_focus(window: &WebviewWindow, keep_expanded: bool) {
    crate::transfer::paste_cancel();
    let settings_visible = window
        .app_handle()
        .get_webview_window("settings")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let overlay = window.state::<Overlay>();
    let current = platform::active_window(window, overlay.mode);
    let restore = {
        let mut state = overlay
            .interaction
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        state.expanded = keep_expanded;
        state.engaged = false;
        if settings_visible {
            state.last_target = None;
            None
        } else if current.is_some_and(|front| front.own) {
            state.last_target.take()
        } else {
            None
        }
    };
    apply_shape(window);
    if let Some(restore) = restore {
        trace(format_args!("return focus to previous application"));
        platform::restore_focus(overlay.mode, restore);
    }
    poll(window);
}

pub fn open_panel(window: &WebviewWindow) {
    engage(window);
    let _ = window.emit("island-request", "open");
}

pub fn toggle(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    let expanded = {
        let state = overlay
            .interaction
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if state.detail && !state.manual_hidden {
            drop(state);
            let _ = window.emit("island-back", ());
            return;
        }
        if state.busy && !state.manual_hidden {
            return;
        }
        state.expanded && !state.manual_hidden
    };
    if expanded {
        release(window);
        let _ = window.emit("island-request", "close");
    } else {
        open_panel(window);
    }
}

pub fn apply_shape(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    let shape = *overlay
        .shape
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let passthrough = {
        let mut state = overlay
            .interaction
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let passthrough = state.passthrough();
        if state.last_passthrough != passthrough {
            state.last_passthrough = passthrough;
            trace(format_args!("native passthrough {passthrough}"));
        }
        passthrough
    };
    if !platform::set_shape(window, overlay.mode, shape, passthrough) {
        let _ = window.emit("island-input-warning", ());
    }
}

fn poll(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    let (presentation, hide, reveal) = {
        let mut state = overlay
            .interaction
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if !state.ready || state.manual_hidden {
            return;
        }
        let mut presentation = None;
        if state
            .last_sample
            .is_none_or(|sample| sample.elapsed() >= Duration::from_millis(160))
        {
            state.last_sample = Some(Instant::now());
            let follow = !state.expanded;
            let busy = state.busy && !state.detail;
            drop(state);
            if !busy && overlay.mode != platform::Mode::FloatingWindow {
                if let Some(notch) = platform::refresh_display(window, follow) {
                    let mut old = overlay
                        .notch_width
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if old.unwrap_or_default() != notch {
                        *old = Some(notch);
                        let _ = window.emit("island-display", notch);
                    }
                }
            }
            let front = platform::active_window(window, overlay.mode);
            state = overlay
                .interaction
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(front) = front.filter(|front| !front.own) {
                crate::transfer::observe(front.id);
                state.last_target = (front.id != 0).then_some(front.id);
                if state.presentation != front.presentation {
                    state.presentation = front.presentation;
                    presentation = Some(front.presentation);
                }
            }
        }
        let hide = state.should_hide() && !state.auto_hidden;
        let reveal = !state.should_hide() && state.auto_hidden;
        if hide || reveal {
            state.auto_hidden = hide;
        }
        (presentation, hide, reveal)
    };
    if let Some(presentation) = presentation {
        trace(format_args!("foreground presentation {presentation:?}"));
        let _ = window.emit("island-presentation", presentation);
    }
    if hide || reveal {
        let _ = window.emit("island-visibility", reveal);
    }
    if hide {
        trace(format_args!("fullscreen avoidance hide"));
        let _ = window.hide();
        let _ = window.emit("island-request", "close");
    } else if reveal {
        trace(format_args!("fullscreen avoidance reveal"));
        platform::show_passive(window);
    }
    #[cfg(target_os = "macos")]
    apply_shape(window);
}

#[cfg(target_os = "macos")]
pub fn mouse_down(window: &WebviewWindow) {
    let overlay = window.state::<Overlay>();
    let shape = *overlay.shape.lock().unwrap_or_else(|e| e.into_inner());
    let state = overlay
        .interaction
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if state.expanded
        && !state.busy
        && (state.engaged || state.prefs.trigger == Trigger::Click)
        && platform::pointer(window, overlay.mode, shape).is_some_and(|p| !p.inside)
    {
        drop(state);
        let _ = window.emit("island-request", "close");
    }
}

pub fn monitor(window: WebviewWindow) {
    let queued = Arc::new(AtomicBool::new(false));
    let _ = std::thread::Builder::new()
        .name("omni-window-monitor".into())
        .spawn(move || loop {
            if !queued.swap(true, Ordering::Relaxed) {
                let pending = queued.clone();
                if dispatch(&window, move |window| {
                    poll(window);
                    pending.store(false, Ordering::Relaxed);
                })
                .is_err()
                {
                    queued.store(false, Ordering::Relaxed);
                }
            }
            std::thread::sleep(Duration::from_millis(320));
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_panel_overrides_fullscreen_and_passive_transparency() {
        let mut state = State {
            prefs: Preferences {
                passthrough: true,
                ..Preferences::default()
            },
            presentation: Presentation::Fullscreen,
            ..State::default()
        };
        assert!(state.should_hide());
        assert!(state.passthrough());
        state.engaged = true;
        state.expanded = true;
        assert!(!state.should_hide());
        assert!(!state.passthrough());
        state.engaged = false;
        state.expanded = false;
        assert!(state.should_hide());
        assert!(state.passthrough());
    }
}
