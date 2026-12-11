use serde::{Deserialize, Serialize};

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
    use std::os::raw::{c_char, c_int};

    extern "C" {
        fn omni_cal_free_str(ptr: *mut c_char);
        fn omni_cal_status_json(days: c_int) -> *mut c_char;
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

    pub fn available() -> bool {
        true
    }

    pub fn status(days: u32) -> Result<serde_json::Value, String> {
        unsafe { take_json(omni_cal_status_json(days as c_int)) }
    }

    pub fn request_access() -> Result<serde_json::Value, String> {
        unsafe { take_json(omni_cal_request_access_json()) }
    }

    pub fn upsert(payload: CalendarUpsertPayload) -> Result<CalendarActionResult, String> {
        let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let cstr = CString::new(json).map_err(|_| "日程内容包含非法字符".to_string())?;
        let value = unsafe { take_json(omni_cal_upsert_event_json(cstr.as_ptr())) }?;
        Ok(CalendarActionResult {
            ok: value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            id: value.get("id").and_then(|v| v.as_str()).map(String::from),
            error: value.get("error").and_then(|v| v.as_str()).map(String::from),
        })
    }

    pub fn delete(id: &str) -> Result<CalendarActionResult, String> {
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

    pub fn available() -> bool {
        false
    }

    pub fn status(_days: u32) -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({
            "available": false,
            "permission": "unsupported",
            "calendars": [],
            "events": []
        }))
    }

    pub fn request_access() -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({
            "granted": false,
            "error": "仅 macOS 支持同步系统日历"
        }))
    }

    pub fn upsert(_payload: CalendarUpsertPayload) -> Result<CalendarActionResult, String> {
        Err("仅 macOS 支持编辑系统日历".into())
    }

    pub fn delete(_id: &str) -> Result<CalendarActionResult, String> {
        Err("仅 macOS 支持删除系统日历".into())
    }
}

#[tauri::command]
pub fn calendar_available() -> bool {
    imp::available()
}

#[tauri::command]
pub async fn calendar_status(days: Option<u32>) -> Result<serde_json::Value, String> {
    let d = days.unwrap_or(3).clamp(1, 30);
    tauri::async_runtime::spawn_blocking(move || imp::status(d))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn calendar_request_access() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(imp::request_access)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn calendar_upsert_event(payload: CalendarUpsertPayload) -> Result<CalendarActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || imp::upsert(payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn calendar_delete_event(id: String) -> Result<CalendarActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || imp::delete(&id))
        .await
        .map_err(|e| e.to_string())?
}
