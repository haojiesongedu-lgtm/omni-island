use serde::{Deserialize, Serialize};

#[derive(Default, Deserialize, Serialize)]
pub struct Devices {
    percent: Option<u8>,
    charging: Option<bool>,
    bluetooth: Option<Vec<String>>,
}

impl Devices {
    fn public(mut self) -> Self {
        use std::hash::{BuildHasher, RandomState};
        static KEY: std::sync::LazyLock<RandomState> = std::sync::LazyLock::new(RandomState::new);
        self.percent = self.percent.filter(|p| *p <= 100);
        if let Some(ids) = self.bluetooth.as_mut() {
            for id in ids.iter_mut() {
                *id = format!("{:016x}", KEY.hash_one(&*id));
            }
            ids.sort();
            ids.dedup();
        }
        self
    }
}

#[tauri::command]
pub async fn device_snapshot() -> Devices {
    tauri::async_runtime::spawn_blocking(|| read().public())
        .await
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn read() -> Devices {
    use std::ffi::{c_char, CStr};
    extern "C" {
        fn oi_devices() -> *mut c_char;
        fn oi_free_devices(ptr: *mut c_char);
    }
    unsafe {
        let raw = oi_devices();
        if raw.is_null() {
            return Devices::default();
        }
        let value = serde_json::from_slice(CStr::from_ptr(raw).to_bytes()).unwrap_or_default();
        oi_free_devices(raw);
        value
    }
}

#[cfg(target_os = "linux")]
fn read() -> Devices {
    use std::fs::{read_dir, read_to_string};
    let mut result = Devices {
        bluetooth: bluez(),
        ..Default::default()
    };
    let mut batteries = read_dir("/sys/class/power_supply")
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            read_to_string(p.join("type")).is_ok_and(|s| s.trim() == "Battery")
                && !read_to_string(p.join("scope")).is_ok_and(|s| s.trim() == "Device")
                && !read_to_string(p.join("present")).is_ok_and(|s| s.trim() == "0")
        });
    if let (Some(path), None) = (batteries.next(), batteries.next()) {
        result.percent = read_to_string(path.join("capacity"))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        result.charging = match read_to_string(path.join("status"))
            .unwrap_or_default()
            .trim()
        {
            "Charging" => Some(true),
            "Discharging" | "Full" | "Not charging" => Some(false),
            _ => None,
        };
    }
    result
}

#[cfg(target_os = "linux")]
fn bluez() -> Option<Vec<String>> {
    use zbus::blocking::{
        connection::Builder,
        fdo::{DBusProxy, ObjectManagerProxy},
    };
    let bus = Builder::system()
        .ok()?
        .method_timeout(std::time::Duration::from_secs(2))
        .build()
        .ok()?;
    let owner = DBusProxy::new(&bus)
        .ok()?
        .get_name_owner("org.bluez".try_into().ok()?)
        .ok()?;
    let objects = ObjectManagerProxy::builder(&bus)
        .destination(owner)
        .ok()?
        .path("/")
        .ok()?
        .build()
        .ok()?
        .get_managed_objects()
        .ok()?;
    let mut ids = vec![];
    let mut adapter = false;
    for (path, interfaces) in objects {
        for (name, properties) in interfaces {
            if name.as_str() == "org.bluez.Adapter1" {
                adapter = true;
            }
            if name.as_str() == "org.bluez.Device1"
                && bool::try_from(properties.get("Connected")?).ok()?
            {
                ids.push(path.to_string());
            }
        }
    }
    adapter.then_some(ids)
}

#[cfg(windows)]
fn read() -> Devices {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut value = Devices {
        bluetooth: classic(),
        ..Default::default()
    };
    let mut p = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut p) }.is_ok() && p.BatteryFlag & 128 == 0 {
        value.percent = Some(p.BatteryLifePercent);
        value.charging = Some(p.BatteryFlag & 8 != 0);
    }
    value
}

#[cfg(windows)]
fn classic() -> Option<Vec<String>> {
    use std::mem::size_of;
    use windows::Win32::{Devices::Bluetooth::*, Foundation::ERROR_NO_MORE_ITEMS};
    let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
        dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
        fReturnConnected: true.into(),
        fIssueInquiry: false.into(),
        ..Default::default()
    };
    let mut device = BLUETOOTH_DEVICE_INFO {
        dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let handle = match BluetoothFindFirstDevice(&params, &mut device) {
            Ok(h) => h,
            Err(e) if e.code() == ERROR_NO_MORE_ITEMS.to_hresult() => return Some(vec![]),
            _ => return None,
        };
        let mut ids = vec![];
        let complete = loop {
            if device.fConnected.as_bool() {
                ids.push(device.Address.Anonymous.ullLong.to_string());
            }
            if let Err(e) = BluetoothFindNextDevice(handle, &mut device) {
                break e.code() == ERROR_NO_MORE_ITEMS.to_hresult();
            }
        };
        let _ = BluetoothFindDeviceClose(handle);
        complete.then_some(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_ids_and_rejects_invalid_capacity() {
        let sample = || {
            Devices {
                percent: Some(255),
                charging: None,
                bluetooth: Some(vec!["fixture".into(), "fixture".into()]),
            }
            .public()
        };
        assert_eq!(sample().percent, None);
        assert_eq!(sample().bluetooth, sample().bluetooth);
        let ids = sample().bluetooth.unwrap();
        assert_eq!(ids.len(), 1);
        assert_ne!(ids[0], "fixture");
        assert_eq!(Devices::default().public().bluetooth, None);
    }
}
