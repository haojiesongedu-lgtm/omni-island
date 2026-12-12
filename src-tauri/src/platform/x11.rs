use crate::{
    interaction::{FrontWindow, Presentation},
    platform::Mode,
};
use std::sync::OnceLock;
use tauri::WebviewWindow;
use x11rb::{connection::Connection, protocol::xproto::*, rust_connection::RustConnection};

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        _NET_SUPPORTED, _NET_ACTIVE_WINDOW, _NET_WM_PID, _NET_WM_STATE,
        _NET_WM_STATE_FULLSCREEN, _NET_WM_STATE_MAXIMIZED_HORZ, _NET_WM_STATE_MAXIMIZED_VERT,
    }
}

struct Session {
    conn: RustConnection,
    root: Window,
    atoms: Atoms,
}

impl Session {
    fn open() -> Option<Self> {
        let (conn, screen) = x11rb::connect(None).ok()?;
        let root = conn.setup().roots.get(screen)?.root;
        let atoms = Atoms::new(&conn).ok()?.reply().ok()?;
        Some(Self { conn, root, atoms })
    }
    fn property(&self, id: Window, key: Atom, kind: AtomEnum) -> Option<Vec<u32>> {
        let reply = self
            .conn
            .get_property(false, id, key, kind, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        let values = reply.value32()?;
        Some(values.collect())
    }
}

fn session() -> Option<&'static Session> {
    static X: OnceLock<Option<Session>> = OnceLock::new();
    X.get_or_init(Session::open).as_ref()
}

pub fn supports_foreground() -> bool {
    let Some(x) = session() else {
        return false;
    };
    let a = &x.atoms;
    x.property(x.root, a._NET_SUPPORTED, AtomEnum::ATOM)
        .is_some_and(|list| {
            [
                a._NET_ACTIVE_WINDOW,
                a._NET_WM_STATE_FULLSCREEN,
                a._NET_WM_STATE_MAXIMIZED_HORZ,
                a._NET_WM_STATE_MAXIMIZED_VERT,
            ]
            .iter()
            .all(|atom| list.contains(atom))
        })
}

pub fn active_window(window: &WebviewWindow, mode: Mode) -> Option<FrontWindow> {
    if mode != Mode::X11 {
        return None;
    }
    let x = session()?;
    let a = &x.atoms;
    let id = *x
        .property(x.root, a._NET_ACTIVE_WINDOW, AtomEnum::WINDOW)?
        .first()?;
    let mut front = FrontWindow {
        id: id as isize,
        own: false,
        presentation: Presentation::Normal,
    };
    if id == 0 {
        return Some(front);
    }
    front.own = x
        .property(id, a._NET_WM_PID, AtomEnum::CARDINAL)
        .and_then(|v| v.first().copied())
        == Some(std::process::id());
    if front.own {
        return Some(front);
    }
    let state = x
        .property(id, a._NET_WM_STATE, AtomEnum::ATOM)
        .unwrap_or_default();
    let fullscreen = state.contains(&a._NET_WM_STATE_FULLSCREEN);
    let maximized = state.contains(&a._NET_WM_STATE_MAXIMIZED_HORZ)
        && state.contains(&a._NET_WM_STATE_MAXIMIZED_VERT);
    if fullscreen || maximized {
        let pos = x
            .conn
            .translate_coordinates(id, x.root, 0, 0)
            .ok()?
            .reply()
            .ok()?;
        let size = x.conn.get_geometry(id).ok()?.reply().ok()?;
        let center = window.outer_position().ok()?.x + window.outer_size().ok()?.width as i32 / 2;
        let y = window.outer_position().ok()?.y;
        let left = i32::from(pos.dst_x);
        let top = i32::from(pos.dst_y);
        if (left..left + i32::from(size.width)).contains(&center)
            && (top - 128..top + i32::from(size.height)).contains(&y)
        {
            front.presentation = if fullscreen {
                Presentation::Fullscreen
            } else {
                Presentation::Maximized
            };
        }
    }
    Some(front)
}

pub fn restore_focus(mode: Mode, id: isize) {
    if mode != Mode::X11 || id == 0 {
        return;
    }
    if let Some(x) = session() {
        let msg = ClientMessageEvent::new(
            32,
            id as u32,
            x.atoms._NET_ACTIVE_WINDOW,
            [1, x11rb::CURRENT_TIME, 0, 0, 0],
        );
        let _ = x.conn.send_event(
            false,
            x.root,
            EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
            msg,
        );
        let _ = x.conn.flush();
    }
}
