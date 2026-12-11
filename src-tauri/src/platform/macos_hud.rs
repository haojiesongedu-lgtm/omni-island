use core_graphics::display::CGDisplay;
use libloading::Library;
use objc2::{
    msg_send,
    rc::{autoreleasepool, Retained},
    runtime::{AnyClass, AnyObject, Bool},
    sel,
};
use objc2_foundation::{NSArray, NSNumber};
use serde::Serialize;
use std::{collections::HashMap, ffi::c_void, time::Duration};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Icon {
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
struct Hud {
    label: &'static str,
    percent: u8,
    icon: Icon,
}

#[repr(C)]
struct AudioAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C" {
    fn AudioObjectGetPropertyData(
        object: u32,
        address: *const AudioAddress,
        qualifiers_size: u32,
        qualifiers: *const c_void,
        size: *mut u32,
        value: *mut c_void,
    ) -> i32;
}

#[link(name = "AudioToolbox", kind = "framework")]
unsafe extern "C" {
    fn AudioHardwareServiceGetPropertyData(
        object: u32,
        address: *const AudioAddress,
        qualifiers_size: u32,
        qualifiers: *const c_void,
        size: *mut u32,
        value: *mut c_void,
    ) -> i32;
}

const fn fourcc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

fn audio<T: Default>(object: u32, selector: &[u8; 4], scope: &[u8; 4], element: u32) -> Option<T> {
    let address = AudioAddress {
        selector: fourcc(selector),
        scope: fourcc(scope),
        element,
    };
    let mut value = T::default();
    let expected = size_of::<T>() as u32;
    let mut size = expected;
    let out = (&mut value as *mut T).cast();
    let result = unsafe {
        if selector == b"vmvc" {
            AudioHardwareServiceGetPropertyData(
                object,
                &address,
                0,
                std::ptr::null(),
                &mut size,
                out,
            )
        } else {
            AudioObjectGetPropertyData(object, &address, 0, std::ptr::null(), &mut size, out)
        }
    };
    (result == 0 && size == expected).then_some(value)
}

fn percent(value: f32) -> Option<u8> {
    (0.0..=1.0)
        .contains(&value)
        .then_some((value * 100.0).round() as u8)
}

fn volume() -> Option<Hud> {
    let device = audio::<u32>(1, b"dOut", b"glob", 0).filter(|device| *device != 0)?;
    let transport = audio::<u32>(device, b"tran", b"glob", 0)
        .unwrap_or_default()
        .to_be_bytes();
    let source = audio::<u32>(device, b"ssrc", b"outp", 0)
        .unwrap_or_default()
        .to_be_bytes();
    let icon = match &transport {
        b"blue" | b"blea" => Icon::Bluetooth,
        b"hdmi" | b"dprt" => Icon::Display,
        b"airp" => Icon::Airplay,
        b"usb " => Icon::Usb,
        _ if &source == b"hdpn" || &source == b"head" => Icon::Headphones,
        _ => Icon::Speaker,
    };
    let muted = audio::<u32>(device, b"mute", b"outp", 0) == Some(1);
    let value = if muted {
        0.0
    } else {
        audio::<f32>(device, b"vmvc", b"outp", 0)
            .or_else(|| audio::<f32>(device, b"volm", b"outp", 0))
            .or_else(|| {
                let left = audio::<f32>(device, b"volm", b"outp", 1)?;
                Some((left + audio::<f32>(device, b"volm", b"outp", 2).unwrap_or(left)) / 2.0)
            })?
    };
    Some(Hud {
        label: if muted { "静音" } else { "音量" },
        percent: percent(value)?,
        icon,
    })
}

type GetBrightness = unsafe extern "C" fn(u32, *mut f32) -> i32;

fn display_levels(library: &Library) -> HashMap<u32, Hud> {
    let Ok(read) = (unsafe { library.get::<GetBrightness>(b"DisplayServicesGetBrightness") })
    else {
        return HashMap::new();
    };
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|display| {
            let mut value = 0.0;
            if unsafe { read(display, &mut value) } != 0 {
                return None;
            }
            Some((
                display,
                Hud {
                    label: "亮度",
                    percent: percent(value)?,
                    icon: Icon::Sun,
                },
            ))
        })
        .collect()
}

fn keyboard_client() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"KeyboardBrightnessClient")?;
    let client: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
    client.filter(|client| {
        let ids: Bool =
            unsafe { msg_send![&**client, respondsToSelector: sel!(copyKeyboardBacklightIDs)] };
        let read: Bool =
            unsafe { msg_send![&**client, respondsToSelector: sel!(brightnessForKeyboard:)] };
        ids.as_bool() && read.as_bool()
    })
}

fn keyboard_levels(client: &AnyObject) -> HashMap<u64, Hud> {
    let list: Option<Retained<NSArray<NSNumber>>> =
        unsafe { msg_send![client, copyKeyboardBacklightIDs] };
    list.iter()
        .flat_map(|list| list.iter())
        .filter_map(|number| {
            let id = number.unsignedLongLongValue();
            let value: f32 = unsafe { msg_send![client, brightnessForKeyboard: id] };
            Some((
                id,
                Hud {
                    label: "键盘背光",
                    percent: percent(value)?,
                    icon: Icon::Keyboard,
                },
            ))
        })
        .collect()
}

fn send(app: &AppHandle, hud: Hud) {
    crate::interaction::trace(format_args!(
        "system HUD {} {}% {:?}",
        hud.label, hud.percent, hud.icon
    ));
    let _ = app.emit("island-system-hud", hud);
}

pub fn monitor(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("omni-system-hud".into())
        .spawn(move || {
            // The private getters are optional, runtime-probed and used only for observation.
            let displays = unsafe {
                Library::new(
                    "/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices",
                )
                .ok()
            };
            let backlight = unsafe {
                Library::new(
                    "/System/Library/PrivateFrameworks/CoreBrightness.framework/CoreBrightness",
                )
                .ok()
            };
            let client = backlight
                .as_ref()
                .and_then(|_| autoreleasepool(|_| keyboard_client()));
            let mut last_volume = None;
            let mut last_displays = HashMap::new();
            let mut last_keyboards = HashMap::new();
            let mut first = true;
            loop {
                autoreleasepool(|_| {
                    let audio = volume();
                    if let (Some(before), Some(next)) = (last_volume, audio) {
                        if before != next {
                            send(&app, next);
                        }
                    }
                    last_volume = audio;

                    let display = displays.as_ref().map(display_levels).unwrap_or_default();
                    for (id, next) in &display {
                        if last_displays.get(id).is_some_and(|before| before != next) {
                            send(&app, *next);
                        }
                    }
                    last_displays = display;

                    let keyboards = client.as_deref().map(keyboard_levels).unwrap_or_default();
                    for (id, next) in &keyboards {
                        if last_keyboards.get(id).is_some_and(|before| before != next) {
                            send(&app, *next);
                        }
                    }
                    last_keyboards = keyboards;
                    if first {
                        crate::interaction::trace(format_args!(
                            "system HUD sources volume={} display={} keyboard={}",
                            last_volume.is_some(),
                            last_displays.len(),
                            last_keyboards.len()
                        ));
                        first = false;
                    }
                });
                std::thread::sleep(Duration::from_millis(140));
            }
        });
}
