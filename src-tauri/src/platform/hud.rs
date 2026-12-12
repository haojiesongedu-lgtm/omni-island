use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Icon {
    Speaker,
    Headphones,
    Bluetooth,
    Display,
    Airplay,
    Usb,
    Sun,
    Keyboard,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Hud {
    pub(super) label: &'static str,
    pub(super) percent: u8,
    pub(super) icon: Icon,
}

pub(super) fn percent(value: f32) -> Option<u8> {
    (0.0..=1.0)
        .contains(&value)
        .then_some((value * 100.0).round() as u8)
}

pub(super) fn send(app: &AppHandle, hud: Hud) {
    crate::interaction::trace(format_args!(
        "system HUD {} {}% {:?}",
        hud.label, hud.percent, hud.icon
    ));
    let _ = app.emit("island-system-hud", hud);
}

pub fn monitor(app: AppHandle) {
    #[cfg(target_os = "macos")]
    super::macos_hud::monitor(app);
    #[cfg(not(target_os = "macos"))]
    super::desktop::monitor_hud(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_readings_are_never_rendered() {
        for value in [f32::NAN, f32::INFINITY, -0.1, 1.1] {
            assert_eq!(percent(value), None);
        }
        assert_eq!(percent(0.0), Some(0));
        assert_eq!(percent(0.527), Some(53));
    }
}
