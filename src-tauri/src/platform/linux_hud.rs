use crate::platform::hud::{percent, send, Hud, Icon};
use libpulse_binding::{
    callbacks::ListResult,
    context::{subscribe::InterestMaskSet, Context, FlagSet, State},
    mainloop::standard::{IterateResult, Mainloop},
    volume::Volume,
};
use std::{cell::Cell, collections::HashMap, fs, rc::Rc, thread, time::Duration};
use tauri::AppHandle;

// PulseAudio and PipeWire's Pulse server both resolve @DEFAULT_SINK@.
// Keep the mainloop asleep between server or sink events.
fn audio(app: &AppHandle) -> Option<()> {
    let mut main = Mainloop::new()?;
    let mut context = Context::new(&main, "OmniIsland")?;
    context.connect(None, FlagSet::NOAUTOSPAWN, None).ok()?;
    let dirty = Rc::new(Cell::new(true));
    let signal = dirty.clone();
    context.set_subscribe_callback(Some(Box::new(move |_, _, _| signal.set(true))));
    let previous = Rc::new(Cell::new(None));
    let mut subscribed = false;
    loop {
        match context.get_state() {
            State::Failed | State::Terminated => return None,
            State::Ready => {
                if !subscribed {
                    context.subscribe(InterestMaskSet::SINK | InterestMaskSet::SERVER, |_| {});
                    subscribed = true;
                }
                if dirty.replace(false) {
                    let last = previous.clone();
                    let app = app.clone();
                    context
                        .introspect()
                        .get_sink_info_by_name("@DEFAULT_SINK@", move |result| {
                            let ListResult::Item(sink) = result else {
                                return;
                            };
                            let port = sink
                                .active_port
                                .as_ref()
                                .and_then(|p| p.name.as_deref())
                                .unwrap_or("");
                            let icon = if sink
                                .name
                                .as_deref()
                                .is_some_and(|name| name.starts_with("bluez"))
                            {
                                Icon::Bluetooth
                            } else if port.contains("headphone") {
                                Icon::Headphones
                            } else if port.contains("hdmi") {
                                Icon::Display
                            } else {
                                Icon::Speaker
                            };
                            let volume = sink.volume.avg().0 as f32 / Volume::NORMAL.0 as f32;
                            if volume * 100. > 255. {
                                return;
                            }
                            let hud = Hud {
                                label: if sink.mute { "静音" } else { "音量" },
                                icon,
                                percent: if sink.mute {
                                    0
                                } else {
                                    (volume * 100.).round() as u8
                                },
                            };
                            let next = (sink.index, hud);
                            if last.replace(Some(next)).is_some_and(|old| old != next) {
                                send(&app, hud);
                            }
                        });
                }
            }
            _ => {}
        }
        if !matches!(main.iterate(true), IterateResult::Success(_)) {
            return None;
        }
    }
}

fn backlights() -> HashMap<std::path::PathBuf, Hud> {
    let mut found = HashMap::new();
    for (path, icon, label) in [
        ("/sys/class/backlight", Icon::Sun, "亮度"),
        ("/sys/class/leds", Icon::Keyboard, "键盘背光"),
    ] {
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            if icon == Icon::Keyboard
                && !entry
                    .file_name()
                    .to_string_lossy()
                    .contains("kbd_backlight")
            {
                continue;
            }
            let read = |key: &str| {
                fs::read_to_string(entry.path().join(key))
                    .ok()?
                    .trim()
                    .parse::<u32>()
                    .ok()
            };
            if let (Some(level), Some(max)) = (
                read("actual_brightness").or_else(|| read("brightness")),
                read("max_brightness"),
            ) {
                if let Some(percent) = percent(level as f32 / max as f32) {
                    found.insert(
                        entry.path(),
                        Hud {
                            label,
                            icon,
                            percent,
                        },
                    );
                }
            }
        }
    }
    found
}

pub fn monitor_hud(app: AppHandle) {
    let sound = app.clone();
    thread::spawn(move || loop {
        audio(&sound);
        thread::sleep(Duration::from_secs(15));
    });
    thread::spawn(move || {
        let mut last = backlights();
        loop {
            thread::sleep(Duration::from_millis(if last.is_empty() {
                15000
            } else {
                400
            }));
            let next = backlights();
            for (id, hud) in &next {
                if last.get(id).is_some_and(|old| old != hud) {
                    send(&app, *hud);
                }
            }
            last = next;
        }
    });
}
