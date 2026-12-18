// Only the clipboard worker can arm a paste, after restoring a live entry.
// Never synthesize global shortcuts. Native backends address one saved text control.
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
#[path = "transfer/mac.rs"]
mod backend;
#[cfg(windows)]
#[path = "transfer/win.rs"]
mod backend;
#[cfg(target_os = "linux")]
#[path = "transfer/linux.rs"]
mod backend;

#[derive(Default)]
struct Gate {
    target: Option<isize>,
    serial: u32,
    started: Option<Instant>,
    armed: Option<(u64, u64)>,
}
impl Gate {
    fn reset(&mut self, target: Option<isize>) {
        self.target = target;
        self.started = None;
        self.armed = None;
    }
    fn observe(&mut self, id: isize) {
        if self.target.is_some_and(|t| t != id) {
            self.reset(None);
        }
    }
    fn begin(&mut self) -> u32 {
        self.serial = self.serial.wrapping_add(1);
        if self.started.is_some() {
            self.reset(None);
        }
        self.started = Some(Instant::now());
        self.serial
    }
    fn valid(&self, ticket: u32) -> bool {
        self.serial == ticket
            && self.target.is_some()
            && self
                .started
                .is_some_and(|t| t.elapsed() < Duration::from_secs(2))
    }
    fn consume(&mut self, ticket: u32, sequence: u64) -> Option<isize> {
        let ok = self.valid(ticket)
            && sequence != 0
            && self.armed.is_some_and(|(_, seq)| seq == sequence);
        let target = self.target;
        self.reset(None);
        target.filter(|_| ok)
    }
}
static GATE: Mutex<Gate> = Mutex::new(Gate {
    target: None,
    serial: 0,
    started: None,
    armed: None,
});

pub fn capture(id: isize) {
    let target = backend::capture(id).then_some(id);
    GATE.lock().unwrap().reset(target);
}
pub fn observe(id: isize) {
    GATE.lock().unwrap().observe(id);
}
#[tauri::command]
pub fn paste_cancel() {
    GATE.lock().unwrap().reset(None);
}
#[tauri::command]
pub fn paste_begin() -> u32 {
    GATE.lock().unwrap().begin()
}

pub fn pending(ticket: u32) -> bool {
    let gate = GATE.lock().unwrap();
    gate.serial == ticket
        && gate.armed.is_none()
        && gate
            .started
            .is_some_and(|t| t.elapsed() < Duration::from_secs(2))
}

pub fn prepare(ticket: u32, id: u64, text: &str, clip: &mut arboard::Clipboard) {
    if !GATE.lock().unwrap().valid(ticket) || text.is_empty() || text.contains('\0') {
        return;
    }
    let seq = backend::sequence();
    if seq == 0 || clip.get_text().ok().as_deref() != Some(text) || backend::sequence() != seq {
        return;
    }
    let mut gate = GATE.lock().unwrap();
    if gate.valid(ticket) && gate.armed.is_none() {
        gate.armed = Some((id, seq));
    }
}

pub fn ready(ticket: u32, id: u64) -> bool {
    let gate = GATE.lock().unwrap();
    gate.valid(ticket) && gate.armed.is_some_and(|(entry, _)| entry == id)
}

pub fn retain_entry(exists: impl FnOnce(u64) -> bool) {
    let mut gate = GATE.lock().unwrap();
    if gate.armed.is_some_and(|(id, _)| !exists(id)) {
        gate.reset(None);
    }
}

#[tauri::command]
pub fn paste_finish(window: WebviewWindow, ticket: u32) -> bool {
    let seq = backend::sequence();
    let target = GATE.lock().unwrap().consume(ticket, seq);
    target.is_some_and(|id| backend::paste(&window, id, seq))
}

#[tauri::command]
pub fn shelf_drag(window: WebviewWindow, paths: Vec<String>) -> bool {
    crate::clipboard::valid_files(&paths) && backend::drag(&window, paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paste_requires_one_live_ticket_exact_window_and_unchanged_clipboard() {
        let mut gate = Gate::default();
        for failure in [
            "switched", "cancel", "changed", "expired", "repeat", "unarmed", "wrong", "ok",
        ] {
            gate.reset(Some(7));
            let ticket = gate.begin();
            gate.armed = Some((42, 9));
            match failure {
                "switched" => {
                    gate.observe(8);
                    gate.observe(7);
                }
                "cancel" => gate.reset(None),
                "expired" => gate.started = Some(Instant::now() - Duration::from_secs(3)),
                "repeat" => {
                    gate.begin();
                }
                "unarmed" => gate.armed = None,
                _ => {}
            }
            assert_eq!(
                gate.consume(
                    ticket + u32::from(failure == "wrong"),
                    if failure == "changed" { 10 } else { 9 }
                ),
                (failure == "ok").then_some(7)
            );
            assert_eq!(gate.consume(ticket, 9), None);
        }
    }
}
