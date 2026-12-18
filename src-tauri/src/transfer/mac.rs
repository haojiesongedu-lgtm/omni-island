use std::ffi::{c_char, c_void, CString};
use tauri::WebviewWindow;
extern "C" {
    fn oi_capture(pid: i32) -> bool;
    fn oi_sequence() -> u64;
    fn oi_paste(window: *mut c_void, pid: i32, seq: u64) -> bool;
    fn oi_drag(window: *mut c_void, json: *const c_char) -> bool;
}
pub fn capture(id: isize) -> bool {
    unsafe { oi_capture(id as i32) }
}
pub fn sequence() -> u64 {
    unsafe { oi_sequence() }
}
pub fn paste(window: &WebviewWindow, id: isize, seq: u64) -> bool {
    window
        .ns_window()
        .is_ok_and(|w| unsafe { oi_paste(w, id as i32, seq) })
}
pub fn drag(window: &WebviewWindow, paths: Vec<String>) -> bool {
    let Ok(json) = CString::new(serde_json::to_vec(&paths).unwrap()) else {
        return false;
    };
    window
        .ns_window()
        .is_ok_and(|w| unsafe { oi_drag(w, json.as_ptr()) })
}
