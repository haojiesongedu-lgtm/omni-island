#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clipboard;
mod interaction;
mod media;
mod platform;

use platform::{Mode, Shape};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, WebviewWindow,
};

struct Overlay {
    mode: Mode,
    shape: Mutex<Shape>,
    notch_width: Option<f64>,
    interaction: Mutex<interaction::State>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowInfo {
    mode: Mode,
    notch_width: Option<f64>,
    passthrough: bool,
    foreground_detection: bool,
}

#[tauri::command]
fn window_mode(state: tauri::State<'_, Overlay>) -> WindowInfo {
    WindowInfo {
        mode: state.mode,
        notch_width: state.notch_width,
        passthrough: state.mode != Mode::FloatingWindow,
        foreground_detection: cfg!(target_os = "macos") && state.mode != Mode::FloatingWindow,
    }
}

#[tauri::command]
fn window_ready(window: WebviewWindow) -> Result<(), String> {
    let main = window.clone();
    window
        .run_on_main_thread(move || interaction::mark_ready(&main))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn window_shape(window: WebviewWindow, shape: Shape) -> Result<(), String> {
    if !shape.valid() {
        return Err("窗口区域无效".into());
    }
    let main_window = window.clone();
    window
        .run_on_main_thread(move || {
            let state = main_window.state::<Overlay>();
            let mut current = state
                .shape
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if *current == shape {
                return;
            }
            *current = shape;
            drop(current);
            interaction::apply_shape(&main_window);
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn window_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_quit(app: AppHandle) {
    app.exit(0);
}

fn show(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(target_os = "linux")]
fn tray_library_available() -> bool {
    unsafe {
        [
            "libayatana-appindicator3.so.1",
            "libappindicator3.so.1",
            "libayatana-appindicator3.so",
            "libappindicator3.so",
        ]
        .into_iter()
        .any(|name| libloading::Library::new(name).is_ok())
    }
}

fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if !tray_library_available() {
        return Ok(());
    }
    let visible = MenuItem::with_id(app, "visible", "显示 / 隐藏 OmniIsland", true, None::<&str>)?;
    let expand = MenuItem::with_id(app, "expand", "展开 / 收起", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 OmniIsland", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&visible, &expand, &quit])?;
    let mut tray = TrayIconBuilder::with_id("island")
        .tooltip("OmniIsland")
        .menu(&menu)
        .on_menu_event(|app, event| {
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            match event.id.as_ref() {
                "visible" => {
                    if window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false)
                    {
                        let _ = window.hide();
                    } else {
                        interaction::open_panel(&window);
                    }
                }
                "expand" => {
                    interaction::toggle(&window);
                }
                "quit" => app.exit(0),
                _ => {}
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app).map(|_| ())
}

fn main() {
    #[cfg(unix)]
    let instance = match platform::unix_instance::claim() {
        Ok(platform::unix_instance::Claim::Primary(listener)) => Some(listener),
        Ok(platform::unix_instance::Claim::Forwarded) => return,
        Err(error) => {
            eprintln!("Single-instance socket unavailable: {error}");
            None
        }
    };
    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_webview_window("main") {
            interaction::open_panel(&window);
        }
    }));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(clipboard::Service::start())
        .invoke_handler(tauri::generate_handler![
            window_mode,
            window_ready,
            window_shape,
            window_minimize,
            window_quit,
            interaction::window_interaction,
            interaction::window_engage,
            interaction::window_release,
            interaction::configure_shortcut,
            media::media_snapshot,
            media::media_control,
            media::media_artwork,
            clipboard::clipboard_status,
            clipboard::clipboard_recording,
            clipboard::clipboard_clear,
            clipboard::clipboard_restore,
            clipboard::shelf_copy_path,
        ])
        .on_webview_event(|_, event| {
            use tauri::DragDropEvent::{Drop, Enter, Leave};
            if let tauri::WebviewEvent::DragDrop(event) = event {
                match event {
                    Enter { paths, .. } => interaction::trace(format_args!(
                        "file drag entered with {} path(s)",
                        paths.len()
                    )),
                    Drop { paths, .. } => interaction::trace(format_args!(
                        "file drop received with {} path(s)",
                        paths.len()
                    )),
                    Leave => interaction::trace(format_args!("file drag left the island")),
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            #[cfg(unix)]
            if let Some(primary) = instance {
                platform::unix_instance::listen(primary, app.handle().clone());
            }
            if let Some(window) = app.get_webview_window("main") {
                let width = platform::fit(&window);
                let mode = platform::initialize(&window);
                let shape = Shape::compact(mode, width);
                #[cfg(target_os = "macos")]
                let notch_width = platform::notch_width(&window);
                #[cfg(not(target_os = "macos"))]
                let notch_width = None;
                app.manage(Overlay {
                    mode,
                    shape: Mutex::new(shape),
                    notch_width,
                    interaction: Mutex::new(interaction::State::default()),
                });
                interaction::apply_shape(&window);
                interaction::install_shortcut(app.handle(), mode);
                #[cfg(target_os = "macos")]
                platform::macos_hud::monitor(app.handle().clone());
                #[cfg(target_os = "macos")]
                if mode.global_shortcut() {
                    platform::observe_mouse_motion(window.clone());
                    interaction::monitor(window.clone());
                }
                let native = window.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. }) {
                        interaction::apply_shape(&native);
                    } else if matches!(event, tauri::WindowEvent::Focused(false)) {
                        let _ = native.emit("island-blur", ());
                    }
                });
            }
            if let Err(error) = install_tray(app.handle()) {
                eprintln!("Tray unavailable: {error}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to initialize OmniIsland");

    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        if matches!(_event, tauri::RunEvent::Reopen { .. }) {
            if let Some(window) = _app.get_webview_window("main") {
                interaction::open_panel(&window);
            }
        }
    });
}
