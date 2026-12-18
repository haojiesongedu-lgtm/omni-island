#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agents;
mod calendar;
mod clipboard;
mod devices;
mod extensions;
mod transfer;
mod interaction;
mod media;
mod monitor;
mod platform;
mod weather;

use platform::{Mode, Shape};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
#[cfg(not(target_os = "macos"))]
use tauri::menu::CheckMenuItem;
use tauri_plugin_autostart::MacosLauncher;
#[cfg(not(target_os = "macos"))]
use tauri_plugin_autostart::ManagerExt;

static FORCE_QUIT: AtomicBool = AtomicBool::new(false);

struct Overlay {
    mode: Mode,
    shape: Mutex<Shape>,
    notch_width: Mutex<Option<f64>>,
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

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: &'static str,
    arch: &'static str,
    version: String,
    autostart_supported: bool,
    calendar_supported: bool,
    calendar_native_sync: bool,
    tray_available: bool,
    foreground_detection: bool,
    global_shortcut: bool,
}

#[tauri::command]
fn window_mode(state: tauri::State<'_, Overlay>) -> WindowInfo {
    WindowInfo {
        mode: state.mode,
        notch_width: *state.notch_width.lock().unwrap_or_else(|e| e.into_inner()),
        passthrough: state.mode != Mode::FloatingWindow,
        foreground_detection: state.mode.foreground_detection(),
    }
}

#[tauri::command]
fn app_platform_info(app: AppHandle) -> PlatformInfo {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    #[cfg(target_os = "linux")]
    let tray_available = tray_library_available();
    #[cfg(not(target_os = "linux"))]
    let tray_available = true;

    PlatformInfo {
        os,
        arch: std::env::consts::ARCH,
        version: app.package_info().version.to_string(),
        autostart_supported: cfg!(any(target_os = "windows", target_os = "linux")),
        calendar_supported: true,
        calendar_native_sync: cfg!(target_os = "macos"),
        tray_available,
        foreground_detection: app.state::<Overlay>().mode.foreground_detection(),
        global_shortcut: app.state::<Overlay>().mode.global_shortcut(),
    }
}

#[tauri::command]
fn autostart_get(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        return Ok(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        app.autolaunch().is_enabled().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn autostart_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = (app, enabled);
        return Ok(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let manager = app.autolaunch();
        if enabled {
            manager.enable().map_err(|e| e.to_string())?;
        } else {
            manager.disable().map_err(|e| e.to_string())?;
        }
        manager.is_enabled().map_err(|e| e.to_string())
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
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || hide_settings(&handle));
    }
    #[cfg(not(target_os = "macos"))]
    {
        FORCE_QUIT.store(true, Ordering::Relaxed);
        app.exit(0);
    }
}

fn hide_settings(app: &AppHandle) {
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.hide();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        interaction::trace(format_args!("settings hidden, activation policy accessory"));
    }
}

#[cfg(target_os = "macos")]
fn macos_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::MenuItemKind;

    let menu = Menu::default(app)?;
    // Tauri puts the application submenu first and its native Quit item last.
    if let Some(MenuItemKind::Submenu(submenu)) = menu.items()?.into_iter().next() {
        if let Some(quit) = submenu.items()?.last() {
            submenu.remove(quit)?;
            submenu.append(&MenuItem::with_id(
                app, "hide-settings", "关闭偏好设置", true, Some("CmdOrCtrl+Q"),
            )?)?;
        }
    }
    Ok(menu)
}

#[tauri::command]
fn close_settings(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || hide_settings(&handle))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn open_settings(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        open_settings_window(&handle, tab.as_deref());
    })
    .map_err(|e| e.to_string())
}

fn open_settings_window(app: &AppHandle, tab: Option<&str>) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);

    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if let Some(tab) = tab {
            let _ = win.emit("settings-tab", tab);
        }
    } else {
        let url = match tab {
            Some(tab) => format!("index.html?view=settings&tab={tab}"),
            None => "index.html?view=settings".to_string(),
        };
        if let Ok(win) = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
            .title("OmniIsland 偏好设置")
            .inner_size(860.0, 600.0)
            .min_inner_size(720.0, 500.0)
            .resizable(true)
            .center()
            .build()
        {
            let handle = app.clone();
            win.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    hide_settings(&handle);
                }
            });
            let _ = win.show();
            let _ = win.set_focus();
        }
    }

    if let Some(main_win) = app.get_webview_window("main") {
        interaction::release(&main_win);
        let _ = main_win.emit("island-request", "close");
    }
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

    #[cfg(target_os = "macos")]
    let menu = {
        let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
        let visible = MenuItem::with_id(app, "visible", "显示 / 隐藏灵动岛", true, None::<&str>)?;
        let sep = PredefinedMenuItem::separator(app)?;
        let quit = MenuItem::with_id(app, "quit", "退出 OmniIsland", true, None::<&str>)?;
        Menu::with_items(app, &[&settings, &visible, &sep, &quit])?
    };

    #[cfg(not(target_os = "macos"))]
    let (menu, autostart_item) = {
        let expand = MenuItem::with_id(app, "expand", "展开 / 收起灵动岛", true, None::<&str>)?;
        let visible = MenuItem::with_id(app, "visible", "显示 / 隐藏灵动岛", true, None::<&str>)?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let settings = MenuItem::with_id(app, "settings", "偏好设置与页面编辑…", true, None::<&str>)?;
        let enabled = app.autolaunch().is_enabled().unwrap_or(false);
        let autostart = CheckMenuItem::with_id(app, "autostart", "开机自动启动", true, enabled, None::<&str>)?;
        let updates = MenuItem::with_id(app, "updates", "检查更新…", true, None::<&str>)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let quit = MenuItem::with_id(app, "quit", "退出 OmniIsland", true, None::<&str>)?;
        let menu = Menu::with_items(
            app,
            &[&expand, &visible, &sep1, &settings, &autostart, &updates, &sep2, &quit],
        )?;
        (menu, autostart)
    };

    let mut tray = TrayIconBuilder::with_id("island")
        .tooltip("OmniIsland")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    interaction::toggle(&window);
                }
            }
        })
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "settings" => open_settings_window(app, None),
            "updates" => open_settings_window(app, Some("updates")),
            "visible" => {
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
                    {
                        interaction::hide_manually(&window);
                    } else {
                        interaction::open_panel(&window);
                    }
                }
            }
            "expand" => {
                if let Some(window) = app.get_webview_window("main") {
                    interaction::toggle(&window);
                }
            }
            #[cfg(not(target_os = "macos"))]
            "autostart" => {
                let current = app.autolaunch().is_enabled().unwrap_or(false);
                let next = !current;
                let res = if next {
                    app.autolaunch().enable()
                } else {
                    app.autolaunch().disable()
                };
                if res.is_ok() {
                    let _ = autostart_item.set_checked(next);
                }
            }
            "quit" => {
                FORCE_QUIT.store(true, Ordering::Relaxed);
                app.exit(0);
            }
            _ => {}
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
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        if event.id.as_ref() == "hide-settings" {
            hide_settings(app);
        }
    });
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_webview_window("main") {
            interaction::open_panel(&window);
        }
    }));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(clipboard::Service::start())
        .invoke_handler(tauri::generate_handler![
            window_mode,
            window_ready,
            window_shape,
            window_minimize,
            window_quit,
            open_settings,
            close_settings,
            app_platform_info,
            autostart_get,
            autostart_set,
            interaction::window_interaction,
            interaction::window_engage,
            interaction::window_release,
            interaction::configure_shortcut,
            monitor::monitor_sample,
            media::media_snapshot,
            devices::device_snapshot,
            media::media_control,
            media::media_seek,
            media::media_artwork,
            media::media_lyrics,
            media::media_output_devices,
            media::media_set_output_device,
            clipboard::clipboard_status,
            clipboard::clipboard_recording,
            clipboard::clipboard_clear,
            clipboard::clipboard_restore,
            clipboard::clipboard_pin,
            clipboard::clipboard_note,
            clipboard::clipboard_prepare,
            clipboard::shelf_share,
            clipboard::shelf_reveal,
            transfer::paste_begin,
            transfer::paste_finish,
            transfer::paste_cancel,
            transfer::shelf_drag,
            clipboard::shelf_copy_paths,
            clipboard::shelf_open_paths,
            clipboard::shelf_copy_path,
            weather::weather_fetch,
            weather::weather_search_city,
            calendar::calendar_available,
            calendar::calendar_status,
            calendar::calendar_request_access,
            calendar::calendar_open_settings,
            calendar::calendar_upsert_event,
            calendar::calendar_delete_event,
            agents::agents_usage_snapshot,
            extensions::extensions_list,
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
                    notch_width: Mutex::new(notch_width),
                    interaction: Mutex::new(interaction::State::default()),
                });
                interaction::apply_shape(&window);
                interaction::install_shortcut(app.handle(), mode);
                platform::hud::monitor(app.handle().clone());
                if mode != Mode::FloatingWindow {
                    #[cfg(target_os = "macos")]
                    platform::observe_mouse_motion(window.clone());
                    interaction::monitor(window.clone());
                }
                let native = window.clone();
                window.on_window_event(move |event| {
                    #[cfg(target_os = "macos")]
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        hide_settings(native.app_handle());
                    }
                    if matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. } | tauri::WindowEvent::Resized(_)) {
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

    app.run(|app, event| {
        match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if code != Some(tauri::RESTART_EXIT_CODE) && !FORCE_QUIT.load(Ordering::Relaxed) {
                    api.prevent_exit();
                    hide_settings(app);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                open_settings_window(app, None);
            }
            _ => {}
        }
    });
}
