use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(not(target_os = "macos"))]
use tauri::Manager;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarUpsertPayload {
    pub id: Option<String>,
    pub title: String,
    pub notes: Option<String>,
    pub location: Option<String>,
    pub calendar_id: Option<String>,
    pub start_ms: f64,
    pub end_ms: f64,
    pub all_day: bool,
    #[serde(default)]
    pub reminder_minutes: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarActionResult {
    pub ok: bool,
    pub id: Option<String>,
    pub error: Option<String>,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::os::raw::c_char;

    extern "C" {
        fn omni_cal_free_str(ptr: *mut c_char);
        fn omni_cal_status_json(start_ms: f64, end_ms: f64) -> *mut c_char;
        fn omni_cal_request_access_json() -> *mut c_char;
        fn omni_cal_upsert_event_json(payload_json: *const c_char) -> *mut c_char;
        fn omni_cal_delete_event_json(event_id: *const c_char) -> *mut c_char;
    }

    unsafe fn take_json(ptr: *mut c_char) -> Result<serde_json::Value, String> {
        if ptr.is_null() {
            return Err("macOS 日历桥接返回空指针".into());
        }
        let text = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        omni_cal_free_str(ptr);
        serde_json::from_str(&text).map_err(|e| format!("解析 macOS 日历数据失败: {e}"))
    }

    pub fn status(_app: &AppHandle, range: Option<(f64, f64)>) -> Result<serde_json::Value, String> {
        let (start, end) = range.unwrap_or((0.0, 0.0));
        let mut val = unsafe { take_json(omni_cal_status_json(start, end)) }?;
        if let Some(obj) = val.as_object_mut() {
            obj.insert("nativeSync".into(), serde_json::Value::Bool(true));
            obj.insert(
                "syncedAtMs".into(),
                serde_json::Value::Number(chrono::Utc::now().timestamp_millis().into()),
            );
        }
        crate::interaction::trace(format_args!(
            "calendar permission={} calendars={} events={}",
            val["permission"].as_str().unwrap_or("unknown"),
            val["calendarCount"].as_u64().unwrap_or(0),
            val["events"].as_array().map_or(0, Vec::len),
        ));
        Ok(val)
    }

    pub fn request_access() -> Result<serde_json::Value, String> {
        let result = unsafe { take_json(omni_cal_request_access_json()) };
        crate::interaction::trace(format_args!(
            "calendar access result={}",
            match result.as_ref().ok().and_then(|val| val["granted"].as_bool()) {
                Some(true) => "granted",
                Some(false) if result.as_ref().is_ok_and(|val| val["error"].is_null()) => "denied",
                _ => "error",
            },
        ));
        result
    }

    pub fn upsert(_app: &AppHandle, payload: CalendarUpsertPayload) -> Result<CalendarActionResult, String> {
        let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let cstr = CString::new(json).map_err(|_| "日程内容包含非法字符".to_string())?;
        let value = unsafe { take_json(omni_cal_upsert_event_json(cstr.as_ptr())) }?;
        Ok(CalendarActionResult {
            ok: value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            id: value.get("id").and_then(|v| v.as_str()).map(String::from),
            error: value.get("error").and_then(|v| v.as_str()).map(String::from),
        })
    }

    pub fn delete(_app: &AppHandle, id: &str) -> Result<CalendarActionResult, String> {
        let cstr = CString::new(id).map_err(|_| "日程 ID 非法".to_string())?;
        let value = unsafe { take_json(omni_cal_delete_event_json(cstr.as_ptr())) }?;
        Ok(CalendarActionResult {
            ok: value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            id: None,
            error: value.get("error").and_then(|v| v.as_str()).map(String::from),
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    #[derive(Debug, Clone, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct StoredEvent {
        id: String,
        title: String,
        notes: String,
        location: String,
        calendar_id: String,
        calendar_title: String,
        calendar_color: String,
        writable: bool,
        all_day: bool,
        start_ms: f64,
        end_ms: f64,
        #[serde(default)]
        reminder_minutes: Option<u32>,
    }

    fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir.join("calendar_events.json"))
    }

    fn load_events(app: &AppHandle) -> Vec<StoredEvent> {
        let Ok(path) = store_path(app) else {
            return Vec::new();
        };
        let Ok(raw) = fs::read_to_string(path) else {
            return Vec::new();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    fn save_events(app: &AppHandle, events: &[StoredEvent]) -> Result<(), String> {
        let path = store_path(app)?;
        let json = serde_json::to_string_pretty(events).map_err(|e| e.to_string())?;
        fs::write(path, json).map_err(|e| e.to_string())
    }

    pub fn status(app: &AppHandle, range: Option<(f64, f64)>) -> Result<serde_json::Value, String> {
        let mut events = load_events(app);
        if let Some((start, end)) = range {
            events.retain(|ev| crate::calendar::overlaps_range(ev.start_ms, ev.end_ms, start, end));
        }
        events.sort_by(|a, b| a.start_ms.partial_cmp(&b.start_ms).unwrap_or(std::cmp::Ordering::Equal));
        Ok(serde_json::json!({
            "available": true,
            "nativeSync": false,
            "syncedAtMs": chrono::Utc::now().timestamp_millis(),
            "calendarCount": 1,
            "permission": "authorized",
            "calendars": [{
                "id": "local",
                "title": "本地日程",
                "writable": true,
                "isDefault": true,
                "color": "#38bdf8"
            }],
            "events": events
        }))
    }

    pub fn request_access() -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({ "granted": true }))
    }

    pub fn upsert(app: &AppHandle, payload: CalendarUpsertPayload) -> Result<CalendarActionResult, String> {
        let title = payload.title.trim().to_string();
        if title.is_empty() {
            return Ok(CalendarActionResult {
                ok: false,
                id: None,
                error: Some("日程标题不能为空".into()),
            });
        }
        let mut events = load_events(app);
        let id = payload.id.filter(|s| !s.is_empty()).unwrap_or_else(|| {
            format!("local-{}", chrono::Utc::now().timestamp_micros())
        });
        let end_ms = if payload.end_ms <= payload.start_ms {
            payload.start_ms + 3_600_000.0
        } else {
            payload.end_ms
        };
        let record = StoredEvent {
            id: id.clone(),
            title,
            notes: payload.notes.unwrap_or_default(),
            location: payload.location.unwrap_or_default(),
            calendar_id: "local".into(),
            calendar_title: "本地日程".into(),
            calendar_color: "#38bdf8".into(),
            writable: true,
            all_day: payload.all_day,
            start_ms: payload.start_ms,
            end_ms,
            reminder_minutes: payload.reminder_minutes,
        };
        if let Some(existing) = events.iter_mut().find(|e| e.id == id) {
            *existing = record;
        } else {
            events.push(record);
        }
        save_events(app, &events)?;
        Ok(CalendarActionResult {
            ok: true,
            id: Some(id),
            error: None,
        })
    }

    pub fn delete(app: &AppHandle, id: &str) -> Result<CalendarActionResult, String> {
        let mut events = load_events(app);
        let before = events.len();
        events.retain(|e| e.id != id);
        if events.len() == before {
            return Ok(CalendarActionResult {
                ok: false,
                id: None,
                error: Some("日程不存在".into()),
            });
        }
        save_events(app, &events)?;
        Ok(CalendarActionResult {
            ok: true,
            id: None,
            error: None,
        })
    }
}

pub fn overlaps_range(ev_start: f64, ev_end: f64, range_start: f64, range_end: f64) -> bool {
    if ev_start >= range_end {
        return false;
    }
    if ev_end <= range_start {
        return ev_start == ev_end && ev_start >= range_start;
    }
    true
}

#[tauri::command]
pub fn calendar_available() -> bool {
    true
}

#[tauri::command]
pub async fn calendar_status(
    app: AppHandle,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
) -> Result<serde_json::Value, String> {
    let range = match (start_ms, end_ms) {
        (None, None) => None,
        (Some(start), Some(end))
            if start.is_finite() && end.is_finite() && end > start
                && end - start <= 45.0 * 86_400_000.0 =>
        {
            Some((start, end))
        }
        _ => return Err("日历查询时间范围无效".into()),
    };
    tauri::async_runtime::spawn_blocking(move || imp::status(&app, range))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn calendar_open_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前系统使用本地日历".into())
}

#[tauri::command]
pub async fn calendar_request_access() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(imp::request_access)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn calendar_upsert_event(
    app: AppHandle,
    payload: CalendarUpsertPayload,
) -> Result<CalendarActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || imp::upsert(&app, payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn calendar_delete_event(app: AppHandle, id: String) -> Result<CalendarActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || imp::delete(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_overlap_handles_boundaries_and_cross_month_spans() {
        let start = 1_000.0;
        let end = 2_000.0;
        assert!(overlaps_range(500.0, 1_500.0, start, end));
        assert!(overlaps_range(1_500.0, 2_500.0, start, end));
        assert!(overlaps_range(1_000.0, 1_000.0, start, end));
        assert!(!overlaps_range(500.0, 1_000.0, start, end));
        assert!(!overlaps_range(2_000.0, 2_500.0, start, end));
    }

    #[test]
    fn upsert_payload_defaults_reminder_minutes_when_omitted() {
        let legacy = r#"{"title":"Standup","startMs":1000,"endMs":2000,"allDay":false}"#;
        let parsed: CalendarUpsertPayload = serde_json::from_str(legacy).expect("legacy payload");
        assert_eq!(parsed.reminder_minutes, None);

        let with_rem = r#"{"title":"Standup","startMs":1000,"endMs":2000,"allDay":false,"reminderMinutes":15}"#;
        let parsed2: CalendarUpsertPayload = serde_json::from_str(with_rem).expect("reminder payload");
        assert_eq!(parsed2.reminder_minutes, Some(15));
    }
}
