use gtk::{gdk, prelude::*, TargetEntry, TargetFlags, TargetList};
use std::cell::RefCell;
use tauri::WebviewWindow;

// X11 has no reliable cross-client IME/selection identity. Wayland additionally
// requires the original compositor serial. Keep clipboard copy on both.
pub fn capture(_: isize) -> bool {
    false
}
pub fn sequence() -> u64 {
    0
}
pub fn paste(_: &WebviewWindow, _: isize, _: u64) -> bool {
    false
}

thread_local! {
    static ACTIVE: RefCell<Option<(gdk::DragContext, Vec<String>)>> = const { RefCell::new(None) };
}
pub fn drag(window: &WebviewWindow, paths: Vec<String>) -> bool {
    if !gtk::is_initialized_main_thread() || ACTIVE.with(|slot| slot.borrow().is_some()) {
        return false;
    }
    let Ok(view) = window.gtk_window() else {
        return false;
    };
    let Some(surface) = view.window() else {
        return false;
    };
    let display = surface.display();
    if !display.type_().name().contains("X11") {
        return false;
    }
    let Some(pointer) = display.default_seat().and_then(|s| s.pointer()) else {
        return false;
    };
    let (_, x, y, mask) = surface.device_position(&pointer);
    if !mask.contains(gdk::ModifierType::BUTTON1_MASK) {
        return false;
    }
    let uris: Vec<_> = paths
        .iter()
        .filter_map(|p| url::Url::from_file_path(p).ok().map(String::from))
        .collect();
    if uris.len() != paths.len() {
        return false;
    }
    let targets = TargetList::new(&[TargetEntry::new("text/uri-list", TargetFlags::OTHER_APP, 1)]);
    let Some(context) =
        view.drag_begin_with_coordinates(&targets, gdk::DragAction::COPY, 1, None, x, y)
    else {
        return false;
    };
    ACTIVE.with(|slot| slot.replace(Some((context.clone(), uris))));
    let get = view.connect_drag_data_get(|_, ctx, data, _, _| {
        ACTIVE.with(|slot| {
            if let Some((current, paths)) = slot.borrow().as_ref() {
                if ctx == current {
                    data.set_uris(&paths.iter().map(String::as_str).collect::<Vec<_>>());
                }
            }
        });
    });
    let handlers = RefCell::new(Some((get, None)));
    let end = std::rc::Rc::new(handlers);
    let cleanup = end.clone();
    let handler = view.connect_drag_end(move |view, ctx| {
        if ctx != &context {
            return;
        }
        ACTIVE.with(|slot| slot.take());
        if let Some((get, end)) = cleanup.take() {
            view.disconnect(get);
            if let Some(id) = end {
                view.disconnect(id);
            }
        }
    });
    end.borrow_mut().as_mut().unwrap().1 = Some(handler);
    true
}
