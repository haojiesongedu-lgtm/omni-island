use std::{mem::size_of, sync::Mutex};
use tauri::WebviewWindow;
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM},
        Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
        System::{
            Com::{CoTaskMemFree, IDataObject},
            DataExchange::GetClipboardSequenceNumber,
            Ole::DROPEFFECT_COPY,
            Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION},
        },
        UI::{
            Input::{
                Ime::ImmIsIME,
                KeyboardAndMouse::{GetAsyncKeyState, GetKeyboardLayout},
            },
            Shell::{
                BHID_DataObject, SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
                SHParseDisplayName,
            },
            WindowsAndMessaging::*,
        },
    },
};

static SAVED: Mutex<Option<(u32, u32, isize)>> = Mutex::new(None);
unsafe fn ordinary(pid: u32) -> bool {
    if pid == std::process::id() {
        return false;
    }
    let Ok(proc) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
        return false;
    };
    let mut token = HANDLE::default();
    let ok = OpenProcessToken(proc, TOKEN_QUERY, &mut token).is_ok();
    let _ = CloseHandle(proc);
    if !ok {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut len = 0;
    let ok = GetTokenInformation(
        token,
        TokenElevation,
        Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
        size_of::<TOKEN_ELEVATION>() as u32,
        &mut len,
    )
    .is_ok();
    let _ = CloseHandle(token);
    ok && elevation.TokenIsElevated == 0
}

unsafe fn control(id: isize) -> Option<(u32, u32, isize)> {
    let hwnd = HWND(id as *mut _);
    let mut pid = 0;
    let tid = GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if tid == 0 || !ordinary(pid) {
        return None;
    }
    let layout = GetKeyboardLayout(tid);
    // Non-US layouts and input method profiles fail closed to copy only.
    if layout.is_invalid() || ImmIsIME(layout).as_bool() || (layout.0 as usize & 0xffff) != 0x0409 {
        return None;
    }
    let mut gui = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    GetGUIThreadInfo(tid, &mut gui).ok()?;
    let edit = gui.hwndFocus;
    if gui.hwndActive != hwnd
        || gui.flags.0 & !GUI_CARETBLINKING.0 != 0
        || !IsChild(hwnd, edit).as_bool()
        || GetWindowThreadProcessId(edit, None) != tid
        || !IsWindowVisible(edit).as_bool()
    {
        return None;
    }
    let mut name = [0u16; 64];
    let len = GetClassNameW(edit, &mut name);
    // ES_PASSWORD, ES_READONLY, WS_DISABLED.
    if String::from_utf16_lossy(&name[..len as usize]) != "Edit"
        || GetWindowLongW(edit, GWL_STYLE) & (0x20 | 0x800 | 0x08000000) != 0
    {
        return None;
    }
    Some((pid, tid, edit.0 as isize))
}
pub fn capture(id: isize) -> bool {
    let target = unsafe { control(id) };
    *SAVED.lock().unwrap() = target;
    target.is_some()
}
pub fn sequence() -> u64 {
    unsafe { GetClipboardSequenceNumber() as u64 }
}
pub fn paste(window: &WebviewWindow, id: isize, seq: u64) -> bool {
    let Some(saved) = SAVED.lock().unwrap().take() else {
        return false;
    };
    let Ok(panel) = window.hwnd() else {
        return false;
    };
    unsafe {
        let hwnd = HWND(id as *mut _);
        let front = GetForegroundWindow();
        if front != hwnd && front.0 != panel.0 {
            return false;
        }
        let mut pid = 0;
        if GetWindowThreadProcessId(hwnd, Some(&mut pid)) != saved.1
            || pid != saved.0
            || sequence() != seq
        {
            return false;
        }
        if front != hwnd && !SetForegroundWindow(hwnd).as_bool() {
            return false;
        }
        if control(id) != Some(saved)
            || [1, 2, 16, 17, 18, 27, 91, 92]
                .iter()
                .any(|&k| GetAsyncKeyState(k) < 0)
            || GetForegroundWindow() != hwnd
            || sequence() != seq
        {
            return false;
        }
        // Address the captured control only. Never send Ctrl+V into the global input stream.
        SendMessageTimeoutW(
            HWND(saved.2 as *mut _),
            WM_PASTE,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            200,
            None,
        )
        .0 != 0
    }
}
pub fn drag(window: &WebviewWindow, paths: Vec<String>) -> bool {
    let Ok(panel) = window.hwnd() else {
        return false;
    };
    unsafe {
        if GetAsyncKeyState(1) >= 0 {
            return false;
        }
        let mut ids = vec![];
        for path in &paths {
            let mut id = std::ptr::null_mut();
            if SHParseDisplayName(&HSTRING::from(path), None, &mut id, 0, None).is_err() {
                break;
            }
            ids.push(id.cast_const());
        }
        let array = SHCreateShellItemArrayFromIDLists(&ids);
        for &id in &ids {
            CoTaskMemFree(Some(id.cast()));
        }
        if ids.len() != paths.len() || GetAsyncKeyState(1) >= 0 {
            return false;
        }
        let Ok(data) =
            array.and_then(|a| a.BindToHandler::<_, IDataObject>(None, &BHID_DataObject))
        else {
            return false;
        };
        SHDoDragDrop(Some(HWND(panel.0)), &data, None, DROPEFFECT_COPY)
            .is_ok_and(|effect| effect == DROPEFFECT_COPY)
    }
}
