use super::{position_floating, Mode, Shape};
use crate::media::{Control, Session};
use gtk::{cairo, prelude::*};
use libloading::Library;
use std::collections::HashMap;
use tauri::WebviewWindow;
use zbus::{
    blocking::{fdo::DBusProxy, Connection, Proxy},
    zvariant::OwnedValue,
};

#[path = "linux_hud.rs"]
mod hud;
pub use hud::monitor_hud;
#[path = "x11.rs"]
mod x11;
pub use x11::{active_window, restore_focus, supports_foreground};

pub fn show_passive(window: &WebviewWindow) {
    if let Ok(native) = window.gtk_window() {
        native.set_focus_on_map(false);
    }
    let _ = window.show();
}

pub fn refresh_display(window: &WebviewWindow, follow: bool) -> Option<f64> {
    let native = window.gtk_window().ok()?;
    let display = gtk::prelude::WidgetExt::display(&native);
    let x11 = display.type_().name() == "GdkX11Display";
    let monitor = if follow && x11 {
        let (_, x, y) = display.default_seat()?.pointer()?.position();
        display.monitor_at_point(x, y)
    } else {
        None
    }
    .or_else(|| display.monitor_at_window(&native.window()?))
    .or_else(|| display.primary_monitor())?;
    // GTK positions and input regions share logical coordinates. On Wayland
    // output assignment and top anchoring belong to the layer compositor.
    let area = monitor.workarea();
    let width = area.width().min(super::WIDTH);
    if native.size() != (width, super::HEIGHT) {
        native.resize(width, super::HEIGHT);
    }
    if x11 {
        let pos = (area.x() + (area.width() - width) / 2, area.y());
        if native.position() != pos {
            native.move_(pos.0, pos.1);
        }
    }
    None
}

type GtkWindow = *mut gtk::ffi::GtkWindow;

fn setup_layer(window: &gtk::ApplicationWindow) -> Option<()> {
    // gtk-layer-shell is optional and only used after its Wayland protocol probe succeeds.
    unsafe {
        let library = Library::new("libgtk-layer-shell.so.0").ok()?;
        let supported = library
            .get::<unsafe extern "C" fn() -> i32>(b"gtk_layer_is_supported")
            .ok()?;
        if supported() == 0 || window.is_mapped() {
            return None;
        }
        let init = library
            .get::<unsafe extern "C" fn(GtkWindow)>(b"gtk_layer_init_for_window")
            .ok()?;
        let layer = library
            .get::<unsafe extern "C" fn(GtkWindow, i32)>(b"gtk_layer_set_layer")
            .ok()?;
        let anchor = library
            .get::<unsafe extern "C" fn(GtkWindow, i32, i32)>(b"gtk_layer_set_anchor")
            .ok()?;
        let zone = library
            .get::<unsafe extern "C" fn(GtkWindow, i32)>(b"gtk_layer_set_exclusive_zone")
            .ok()?;
        let keyboard = library
            .get::<unsafe extern "C" fn(GtkWindow, i32)>(b"gtk_layer_set_keyboard_mode")
            .ok()?;
        let version = library
            .get::<unsafe extern "C" fn() -> u32>(b"gtk_layer_get_protocol_version")
            .ok()?;
        if version() < 4 {
            return None;
        }
        if window.is_realized() {
            // WRY can realize the widget before its first map.
            gtk::prelude::WidgetExt::unrealize(window);
        }
        let ptr = window.upcast_ref::<gtk::Window>().as_ptr();
        init(ptr);
        layer(ptr, 3); // overlay
        anchor(ptr, 2, 1); // top only, centered horizontally
        zone(ptr, 0);
        keyboard(ptr, 2); // on demand, never exclusive

        // GTK holds native callbacks after setup.
        std::mem::forget(library);
    }
    Some(())
}

pub fn initialize(window: &WebviewWindow) -> Option<Mode> {
    let native = window.gtk_window().ok()?;
    match gtk::prelude::WidgetExt::display(&native).type_().name() {
        "GdkX11Display" => {
            let display = gtk::prelude::WidgetExt::display(&native);
            if !display.supports_input_shapes() {
                return None;
            }
            position_floating(window).ok()?;
            Some(Mode::X11)
        }
        "GdkWaylandDisplay" => {
            setup_layer(&native)?;
            Some(Mode::LayerShell)
        }
        _ => None,
    }
}

pub fn set_shape(window: &WebviewWindow, _mode: Mode, shape: Shape, passthrough: bool) -> bool {
    let Ok(native) = window.gtk_window() else {
        return false;
    };
    if passthrough {
        native.input_shape_combine_region(Some(&cairo::Region::create()));
        return true;
    }
    let rows: Vec<_> = shape
        .rows()
        .map(|(y, x, width)| cairo::RectangleInt::new(x, y, width, 1))
        .collect();
    let region = cairo::Region::create_rectangles(&rows);
    native.input_shape_combine_region(Some(&region));
    true
}

const PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";

fn player<'a>(bus: &Connection, id: &'a str) -> zbus::Result<Proxy<'a>> {
    Proxy::new(bus, id, PATH, PLAYER)
}

fn session(bus: &Connection, id: &str) -> zbus::Result<Option<Session>> {
    let owner = DBusProxy::new(bus)?.get_name_owner(id.try_into()?).map_err(zbus::Error::from)?;
    let proxy = player(bus, owner.as_str())?;
    let status = proxy.get_property::<String>("PlaybackStatus")?;
    let metadata = proxy.get_property::<HashMap<String, OwnedValue>>("Metadata")?;
    let title = metadata
        .get("xesam:title")
        .and_then(|value| <&str>::try_from(value).ok())
        .unwrap_or("");
    if title.is_empty() || status == "Stopped" {
        return Ok(None);
    }
    let artist = metadata
        .get("xesam:artist")
        .and_then(|value| value.try_clone().ok())
        .and_then(|value| Vec::<String>::try_from(value).ok())
        .unwrap_or_default()
        .join(" · ");
    let source = Proxy::new(bus, owner.as_str(), PATH, "org.mpris.MediaPlayer2")
        .and_then(|proxy| proxy.get_property::<String>("Identity"))
        .unwrap_or_else(|_| id.trim_start_matches(PREFIX).into());
    let playing = status == "Playing";
    let can_control = proxy.get_property("CanControl").unwrap_or(false);
    Ok(Some(Session {
        id: id.into(),
        instance: Some(owner.to_string()),
        track_id: metadata.get("mpris:trackid")
            .and_then(|v| <&zbus::zvariant::ObjectPath>::try_from(v).ok()).map(ToString::to_string),
        title: title.into(),
        artist,
        source,
        playing,
        seconds: proxy.get_property::<i64>("Position").ok().map(micros),
        duration: metadata
            .get("mpris:length")
            .and_then(|value| i64::try_from(value).ok())
            .map(micros),
        seek: can_control
            && proxy.get_property("CanSeek").unwrap_or(false)
            && metadata.contains_key("mpris:trackid"),
        previous: can_control && proxy.get_property("CanGoPrevious").unwrap_or(false),
        toggle: can_control
            && proxy
                .get_property(if playing { "CanPause" } else { "CanPlay" })
                .unwrap_or(false),
        next: can_control && proxy.get_property("CanGoNext").unwrap_or(false),
    }))
}

fn micros(value: i64) -> f64 {
    value as f64 / 1_000_000.0
}

fn connect() -> Result<Connection, String> {
    zbus::blocking::connection::Builder::session()
        .and_then(|builder| {
            builder
                .method_timeout(std::time::Duration::from_secs(2))
                .build()
        })
        .map_err(|_| "MPRIS 会话总线不可用".into())
}

pub fn media_snapshot(_: bool) -> Result<Vec<Session>, String> {
    let bus = connect()?;
    let mut names = DBusProxy::new(&bus)
        .and_then(|proxy| Ok(proxy.list_names()?))
        .map_err(|_| "无法查询 MPRIS 播放器".to_string())?;
    names.sort_by(|left, right| left.as_str().cmp(right.as_str()));
    let mut sessions = Vec::new();
    for name in names
        .iter()
        .filter(|name| name.as_str().starts_with(PREFIX))
    {
        if let Ok(Some(session)) = session(&bus, name.as_str()) {
            sessions.push(session);
        }
    }
    Ok(sessions)
}

pub fn media_control(expected: &Session, action: Control) -> Result<(), String> {
    let id = expected.id.as_str();
    if !id.starts_with(PREFIX) {
        return Err("无效的 MPRIS 播放器".into());
    }
    let bus = connect()?;
    let Some(session) = session(&bus, id).map_err(|_| "播放器已关闭")? else {
        return Err("播放器已停止".into());
    };
    if !session.matches(expected) || session.playing != expected.playing { return Err("track-changed".into()); }
    let method = match action {
        Control::Previous if session.previous => "Previous",
        Control::Toggle if session.toggle => "PlayPause",
        Control::Next if session.next => "Next",
        _ => return Err("播放器不支持此操作".into()),
    };
    player(&bus, session.instance.as_deref().ok_or("track-changed")?)
        .and_then(|proxy| proxy.call::<_, _, ()>(method, &()))
        .map_err(|_| "播放器未执行该操作".into())
}

pub fn media_seek(expected: &Session, seconds: f64) -> Result<(), String> {
    let id = expected.id.as_str();
    if !id.starts_with(PREFIX) {
        return Err("无效的 MPRIS 播放器".into());
    }
    let bus = connect()?;
    if !session(&bus,id).ok().flatten().is_some_and(|s| s.matches(expected) && s.seek) {
        return Err("track-changed".into());
    }
    let proxy = player(&bus, expected.instance.as_deref().ok_or("track-changed")?).map_err(|_| "播放器已关闭")?;
    let metadata = proxy
        .get_property::<HashMap<String, OwnedValue>>("Metadata")
        .map_err(|_| "无曲目")?;
    let track = metadata
        .get("mpris:trackid")
        .and_then(|v| <&zbus::zvariant::ObjectPath>::try_from(v).ok())
        .ok_or("无曲目")?;
    if expected.track_id.as_deref() != Some(track.as_str()) { return Err("track-changed".into()); }
    proxy
        .call::<_, _, ()>("SetPosition", &(track, (seconds * 1_000_000.) as i64))
        .map_err(|_| "播放器无法跳转".into())
}

pub fn media_artwork(id: &str) -> Option<Vec<u8>> {
    if !id.starts_with(PREFIX) {
        return None;
    }
    let bus = connect().ok()?;
    let proxy = player(&bus, id).ok()?;
    let metadata = proxy
        .get_property::<HashMap<String, OwnedValue>>("Metadata")
        .ok()?;
    let uri = <&str>::try_from(metadata.get("mpris:artUrl")?).ok()?;
    let path = url::Url::parse(uri).ok()?.to_file_path().ok()?;
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > crate::media::ARTWORK_LIMIT {
        return None;
    }
    crate::media::bounded_bytes(std::fs::File::open(path).ok()?, crate::media::ARTWORK_LIMIT)
}
