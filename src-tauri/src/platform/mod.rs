use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

pub const WIDTH: i32 = 732;
pub const HEIGHT: i32 = 344;

pub use desktop::{active_window, refresh_display, restore_focus, show_passive};

pub mod hud;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub mod macos_hud;
#[cfg(unix)]
pub mod unix_instance;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
use linux as desktop;
#[cfg(target_os = "macos")]
use macos as desktop;
#[cfg(target_os = "windows")]
use windows as desktop;

#[cfg(target_os = "macos")]
pub use desktop::music_allowed;
pub use desktop::{media_artwork, media_control, media_seek, media_snapshot};
#[cfg(target_os = "macos")]
pub use desktop::{notch_width, observe_mouse_motion, pointer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[cfg(target_os = "macos")]
    MacTop,
    #[cfg(target_os = "windows")]
    Win32,
    #[cfg(target_os = "linux")]
    X11,
    #[cfg(target_os = "linux")]
    LayerShell,
    FloatingWindow,
}

impl Mode {
    pub fn foreground_detection(self) -> bool {
        match self {
            #[cfg(target_os = "linux")]
            Mode::X11 => linux::supports_foreground(),
            #[cfg(target_os = "linux")]
            Mode::LayerShell => false,
            Mode::FloatingWindow => false,
            #[cfg(not(target_os = "linux"))]
            _ => true,
        }
    }

    pub fn global_shortcut(self) -> bool {
        match self {
            #[cfg(target_os = "linux")]
            Mode::LayerShell => false,
            Mode::FloatingWindow => false,
            _ => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    top_radius: f64,
    bottom_radius: f64,
}

impl Shape {
    pub fn valid(self) -> bool {
        [
            self.x,
            self.y,
            self.width,
            self.height,
            self.top_radius,
            self.bottom_radius,
        ]
        .into_iter()
        .all(|value| value.is_finite() && value >= 0.0)
            && self.width >= 1.0
            && self.height >= 1.0
            && self.x + self.width <= f64::from(WIDTH) + 1.0
            && self.y + self.height <= f64::from(HEIGHT) + 1.0
            && self.top_radius + self.bottom_radius <= self.height + 0.01
            && self.top_radius.max(self.bottom_radius) * 2.0 <= self.width + 0.01
    }

    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn inset(self, y: f64) -> f64 {
        let y = y - self.y;
        let (radius, from_edge) = if y < self.top_radius {
            (self.top_radius, y)
        } else if y > self.height - self.bottom_radius {
            (self.bottom_radius, self.height - y)
        } else {
            return 0.0;
        };
        let delta = radius - from_edge;
        radius - (radius * radius - delta * delta).max(0.0).sqrt()
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn contains(self, x: f64, y: f64) -> bool {
        if y < self.y || y >= self.y + self.height {
            return false;
        }
        let inset = self.inset(y);
        x >= self.x + inset && x < self.x + self.width - inset
    }

    #[cfg(any(target_os = "linux", test))]
    pub fn rows(self) -> impl Iterator<Item = (i32, i32, i32)> {
        (self.y.ceil() as i32..(self.y + self.height).floor() as i32).map(move |y| {
            let inset = self.inset(f64::from(y) + 0.5);
            let left = (self.x + inset).ceil() as i32;
            let right = (self.x + self.width - inset).floor() as i32;
            (y, left, right.saturating_sub(left))
        })
    }

    pub fn compact(mode: Mode, available_width: f64) -> Self {
        let flush = cfg!(target_os = "macos") && mode != Mode::FloatingWindow;
        let width = 268.0_f64.min(available_width - 48.0);
        Self {
            x: (available_width - width) / 2.0,
            y: if flush { 0.0 } else { 10.0 },
            width,
            height: 36.0,
            top_radius: if flush { 0.0 } else { 18.0 },
            bottom_radius: if flush { 16.0 } else { 18.0 },
        }
    }
}

pub fn fit(window: &WebviewWindow) -> f64 {
    let width = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .map(|monitor| f64::from(monitor.work_area().size.width) / monitor.scale_factor())
        .unwrap_or(f64::from(WIDTH))
        .clamp(260.0, f64::from(WIDTH));
    let _ = window.set_size(tauri::LogicalSize::new(width, f64::from(HEIGHT)));
    width
}

pub fn initialize(window: &WebviewWindow) -> Mode {
    desktop::initialize(window).unwrap_or_else(|| {
        let _ = window.set_decorations(true);
        let _ = window.set_always_on_top(false);
        let _ = window.center();
        Mode::FloatingWindow
    })
}

pub fn set_shape(window: &WebviewWindow, mode: Mode, shape: Shape, passthrough: bool) -> bool {
    if mode == Mode::FloatingWindow {
        return true;
    }
    desktop::set_shape(window, mode, shape, passthrough)
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn position_floating(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let width = window.outer_size()?.width as i32;
    window.set_position(tauri::PhysicalPosition::new(
        area.position.x + (area.size.width as i32 - width) / 2,
        area.position.y,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_hit_excludes_clear_envelope_and_decorative_ears() {
        let body = Shape {
            x: 24.,
            y: 0.,
            width: 644.,
            height: 204.,
            top_radius: 0.,
            bottom_radius: 26.,
        };
        assert!(body.contains(346., 143.));
        assert!(body.contains(25., 2.));
        assert!(!body.contains(346., 215.));
        assert!(!body.contains(23., 2.));
        assert!(!body.contains(25., 201.));
    }

    #[test]
    fn buffered_detail_bounds_are_valid_at_fractional_positions() {
        let hit = Shape {
            x: 14.,
            y: 0.,
            width: 704.,
            height: 322.,
            top_radius: 0.,
            bottom_radius: 34.,
        };
        assert!(hit.valid());
        assert!(hit.contains(14., 0.));
        assert!(!hit.contains(13., 0.));
        assert!(Shape {
            x: 18.25,
            y: 4.,
            width: 696.,
            height: 324.,
            top_radius: 32.,
            bottom_radius: 32.
        }
        .valid());
        assert!(!Shape { width: 800., ..hit }.valid());
    }

    #[test]
    fn region_excludes_corners() {
        let shape = Shape {
            x: 10.,
            y: 8.,
            width: 236.,
            height: 36.,
            top_radius: 18.,
            bottom_radius: 18.,
        };
        assert!(shape.valid());
        let rows: Vec<_> = shape.rows().collect();
        assert!(rows[0].1 > 10);
        assert_eq!(rows[18], (26, 11, 234));
        assert_eq!(rows[0].2, rows[35].2);
    }
}
