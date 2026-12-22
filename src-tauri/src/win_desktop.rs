use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, WebviewWindow};

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use core::ffi::c_void;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::ptr;
    use std::sync::OnceLock;
    use std::time::Duration;
    use tauri::window::{Color, Effect, EffectsBuilder};
    use tauri::Manager;
    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, HWND};
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, REG_SZ,
    };
    use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetClassNameW, GetForegroundWindow, GetMessageW, SetWindowPos,
        ShowWindow, TranslateMessage, EVENT_SYSTEM_FOREGROUND, HWND_BOTTOM, MSG, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSENDCHANGING, SWP_NOSIZE, SW_SHOWNOACTIVATE, WINEVENT_OUTOFCONTEXT,
        WINEVENT_SKIPOWNPROCESS,
    };

    struct HookCtx {
        app: AppHandle,
        wanted: Arc<AtomicBool>,
        quitting: Arc<AtomicBool>,
        dialog_open: Arc<AtomicBool>,
    }

    static HOOK_CTX: OnceLock<HookCtx> = OnceLock::new();

    fn hwnd_from_window(window: &WebviewWindow) -> Option<HWND> {
        let handle = window.window_handle().ok()?;
        match handle.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get() as *mut c_void),
            _ => None,
        }
    }

    pub fn set_topmost(window: &WebviewWindow, topmost: bool) {
        if let Some(hwnd) = hwnd_from_window(window) {
            let z = if topmost { -1isize } else { -2isize } as HWND;
            unsafe {
                SetWindowPos(
                    hwnd,
                    z,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOSENDCHANGING,
                );
            }
        }
    }

    pub fn lower_window(window: &WebviewWindow) {
        if let Some(hwnd) = hwnd_from_window(window) {
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOSENDCHANGING,
                );
            }
        }
    }

    pub fn show_inactive(window: &WebviewWindow) {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        if let Some(hwnd) = hwnd_from_window(window) {
            unsafe {
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
        } else {
            let _ = window.show();
        }
        lower_window(window);
    }

    pub fn windows_build_number() -> u32 {
        unsafe {
            let subkey: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\0"
                .encode_utf16()
                .collect();
            let mut hkey: HKEY = ptr::null_mut();
            if RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey)
                != ERROR_SUCCESS
            {
                return 0;
            }
            let val_name: Vec<u16> = "CurrentBuildNumber\0".encode_utf16().collect();
            let mut dtype: u32 = 0;
            let mut buf = [0u8; 64];
            let mut len = buf.len() as u32;
            let rc = RegQueryValueExW(
                hkey,
                val_name.as_ptr(),
                ptr::null_mut(),
                &mut dtype,
                buf.as_mut_ptr(),
                &mut len,
            );
            RegCloseKey(hkey);
            if rc != ERROR_SUCCESS || dtype != REG_SZ {
                return 0;
            }
            let u16s = std::slice::from_raw_parts(buf.as_ptr() as *const u16, (len as usize) / 2);
            let nul = u16s.iter().position(|&c| c == 0).unwrap_or(u16s.len());
            String::from_utf16_lossy(&u16s[..nul])
                .trim()
                .parse::<u32>()
                .unwrap_or(0)
        }
    }

    pub fn apply_window_material(window: &WebviewWindow) -> bool {
        if let Some(hwnd) = hwnd_from_window(window) {
            unsafe {
                // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
                let round: i32 = 2;
                DwmSetWindowAttribute(
                    hwnd,
                    33,
                    &round as *const i32 as *const c_void,
                    std::mem::size_of::<i32>() as u32,
                );
                // DWMWA_BORDER_COLOR = 34, DWMWA_COLOR_NONE = 0xFFFFFFFE (removes Windows 11 1px outline)
                let no_border: u32 = 0xFFFF_FFFE;
                DwmSetWindowAttribute(
                    hwnd,
                    34,
                    &no_border as *const u32 as *const c_void,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
        if windows_build_number() >= 22621 {
            let _ = window.set_effects(
                EffectsBuilder::new()
                    .effect(Effect::Acrylic)
                    .color(Color(128, 128, 128, 2))
                    .build(),
            );
            true
        } else {
            false
        }
    }

    pub fn set_startup(enabled: bool) {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let exe_cmd = format!("\"{}\"", exe.display());
        unsafe {
            let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
                .encode_utf16()
                .collect();
            let mut hkey: HKEY = ptr::null_mut();
            if RegCreateKeyW(HKEY_CURRENT_USER, subkey.as_ptr(), &mut hkey) != ERROR_SUCCESS {
                return;
            }
            // Clean up legacy Electron login-item value if upgrading from v1.4.1
            let legacy: Vec<u16> = "electron.app.Daydesk Notes\0".encode_utf16().collect();
            RegDeleteValueW(hkey, legacy.as_ptr());

            let val_name: Vec<u16> = "Daydesk Notes\0".encode_utf16().collect();
            if enabled {
                let wide: Vec<u16> = exe_cmd.encode_utf16().chain(Some(0)).collect();
                let byte_len = (wide.len() * std::mem::size_of::<u16>()) as u32;
                RegSetValueExW(
                    hkey,
                    val_name.as_ptr(),
                    0,
                    REG_SZ,
                    wide.as_ptr() as *const u8,
                    byte_len,
                );
            } else {
                RegDeleteValueW(hkey, val_name.as_ptr());
            }
            RegCloseKey(hkey);
        }
    }

    fn is_desktop_class(hwnd: HWND) -> bool {
        if hwnd.is_null() {
            return false;
        }
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return false;
        }
        let name = String::from_utf16_lossy(&buf[..len as usize]);
        matches!(name.as_str(), "Progman" | "WorkerW")
    }

    fn resurface_if_desktop(app: &AppHandle, wanted: &AtomicBool, quitting: &AtomicBool, dialog_open: &AtomicBool) {
        if quitting.load(Ordering::Relaxed)
            || !wanted.load(Ordering::Relaxed)
            || dialog_open.load(Ordering::Relaxed)
        {
            return;
        }
        let fg = unsafe { GetForegroundWindow() };
        if !is_desktop_class(fg) {
            return;
        }
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = app_clone.get_webview_window("main") {
                if win.is_minimized().unwrap_or(false) || !win.is_visible().unwrap_or(true) {
                    show_inactive(&win);
                } else {
                    lower_window(&win);
                }
            }
        });
    }

    unsafe extern "system" fn win_event_proc(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _thread_id: u32,
        _time: u32,
    ) {
        if event != EVENT_SYSTEM_FOREGROUND || !is_desktop_class(hwnd) {
            return;
        }
        let Some(ctx) = HOOK_CTX.get() else {
            return;
        };
        resurface_if_desktop(&ctx.app, &ctx.wanted, &ctx.quitting, &ctx.dialog_open);
        // Second delayed check catches Win+D minimize animation finishing slightly after foreground switch
        let app_delayed = ctx.app.clone();
        let wanted = ctx.wanted.clone();
        let quitting = ctx.quitting.clone();
        let dialog_open = ctx.dialog_open.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(85));
            resurface_if_desktop(&app_delayed, &wanted, &quitting, &dialog_open);
        });
    }

    pub fn install_desktop_hook(
        app: AppHandle,
        wanted: Arc<AtomicBool>,
        quitting: Arc<AtomicBool>,
        dialog_open: Arc<AtomicBool>,
    ) {
        let _ = HOOK_CTX.set(HookCtx {
            app,
            wanted,
            quitting,
            dialog_open,
        });
        std::thread::Builder::new()
            .name("daydesk-win-hook".into())
            .spawn(|| unsafe {
                let hook = SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    ptr::null_mut(),
                    Some(win_event_proc),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
                if hook.is_null() {
                    return;
                }
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                UnhookWinEvent(hook);
            })
            .ok();
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::*;
    pub fn set_topmost(_window: &WebviewWindow, _topmost: bool) {}
    pub fn lower_window(_window: &WebviewWindow) {}
    pub fn show_inactive(window: &WebviewWindow) {
        let _ = window.show();
    }
    pub fn apply_window_material(_window: &WebviewWindow) -> bool {
        false
    }
    pub fn set_startup(_enabled: bool) {}
    pub fn install_desktop_hook(
        _app: AppHandle,
        _wanted: Arc<AtomicBool>,
        _quitting: Arc<AtomicBool>,
        _dialog_open: Arc<AtomicBool>,
    ) {
    }
}

pub use imp::{
    apply_window_material, install_desktop_hook, lower_window, set_startup, set_topmost,
    show_inactive,
};
