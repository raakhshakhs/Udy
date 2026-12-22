mod storage;
mod updater;
mod win_desktop;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Response;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, State, WebviewWindow,
    WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use storage::{
    atomic_write_bytes, backup_unreadable_notes, hydrate_notes_for_backup, load_notes_at_boot,
    media_dir, persist_notes, read_media_bytes, read_settings, save_media_b64, user_data_dir,
    validate_notes_file, write_settings, Bounds, Note, NotesFile, Settings,
};
use updater::{check_in_background, launch_installer_and_exit, UpdateState};

pub struct AppState {
    data_dir: PathBuf,
    notes: Mutex<Vec<Note>>,
    settings: Mutex<Settings>,
    storage_error: Mutex<String>,
    glass: bool,
    wanted: Arc<AtomicBool>,
    quitting: Arc<AtomicBool>,
    dialog_open: Arc<AtomicBool>,
    resizing_panel: AtomicBool,
    bounds_gen: Arc<AtomicU64>,
    edge_dock: Arc<AtomicBool>,
    ribbon_open: Arc<AtomicBool>,
    ribbon_gen: Arc<AtomicU64>,
    update_state: Arc<Mutex<UpdateState>>,
    update_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    lock_menu_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    ribbon_menu_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadPayload {
    notes: Vec<Note>,
    storage_error: String,
    glass: bool,
    startup: bool,
    panel_mode: String,
    locked: bool,
    layout_mode: String,
    theme: String,
    accent: String,
    font_style: String,
    edge_dock: bool,
    version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupResult {
    canceled: bool,
    notes: Option<Vec<Note>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UiPrefsPayload {
    layout_mode: String,
    theme: String,
    accent: String,
    font_style: String,
}

fn panel_defaults(mode: &str) -> (f64, f64, f64) {
    match mode {
        "peek" => (368.0, 126.0, 108.0),
        "expanded" => (540.0, 760.0, 420.0),
        _ => (368.0, 540.0, 370.0),
    }
}

fn logical_work_areas(window: &WebviewWindow) -> Vec<Bounds> {
    let mut areas = Vec::new();
    if let Ok(monitors) = window.available_monitors() {
        for m in monitors {
            let scale = m.scale_factor().max(1.0);
            let wa = m.work_area();
            areas.push(Bounds {
                x: (wa.position.x as f64) / scale,
                y: (wa.position.y as f64) / scale,
                width: (wa.size.width as f64) / scale,
                height: (wa.size.height as f64) / scale,
            });
        }
    }
    areas
}

fn primary_logical_area(window: &WebviewWindow) -> Bounds {
    if let Ok(Some(m)) = window.primary_monitor() {
        let scale = m.scale_factor().max(1.0);
        let wa = m.work_area();
        return Bounds {
            x: (wa.position.x as f64) / scale,
            y: (wa.position.y as f64) / scale,
            width: (wa.size.width as f64) / scale,
            height: (wa.size.height as f64) / scale,
        };
    }
    Bounds {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1040.0,
    }
}

fn current_logical_bounds(window: &WebviewWindow) -> Option<Bounds> {
    let scale = window.scale_factor().ok()?.max(1.0);
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Bounds {
        x: (pos.x as f64) / scale,
        y: (pos.y as f64) / scale,
        width: (size.width as f64) / scale,
        height: (size.height as f64) / scale,
    })
}

fn place_bounds(
    window: &WebviewWindow,
    settings: &Settings,
    mode: &str,
    anchor: Option<&Bounds>,
) -> Bounds {
    let primary = primary_logical_area(window);
    let areas = logical_work_areas(window);
    let saved = settings
        .panel_bounds
        .get(mode)
        .or_else(|| if mode == "expanded" { settings.bounds.as_ref() } else { None });

    let find_visible = |b: Option<&Bounds>| -> Option<Bounds> {
        let b = b?;
        areas
            .iter()
            .find(|a| {
                b.x >= a.x
                    && b.x + 100.0 <= a.x + a.width
                    && b.y >= a.y
                    && b.y + 40.0 <= a.y + a.height
            })
            .cloned()
    };

    let saved_area = find_visible(saved);
    let area = saved_area
        .clone()
        .or_else(|| find_visible(anchor))
        .unwrap_or(primary);

    let (def_w, def_h, min_h) = panel_defaults(mode);
    let (raw_w, raw_h) = match (saved_area.is_some(), saved) {
        (true, Some(s)) => (s.width, s.height),
        _ => (def_w, def_h),
    };
    let width = raw_w.clamp(320.0, area.width);
    let height = raw_h.clamp(min_h, area.height);

    let raw_x = if saved_area.is_some() {
        saved.map(|s| s.x).unwrap_or(area.x + area.width - width - 18.0)
    } else if let Some(anc) = anchor {
        anc.x + anc.width - width
    } else {
        area.x + area.width - width - 18.0
    };
    let raw_y = if saved_area.is_some() {
        saved.map(|s| s.y).unwrap_or(area.y + 18.0)
    } else if let Some(anc) = anchor {
        anc.y
    } else {
        area.y + 18.0
    };

    Bounds {
        x: raw_x.clamp(area.x, area.x + area.width - width),
        y: raw_y.clamp(area.y, area.y + area.height - height),
        width,
        height,
    }
}

fn apply_bounds(window: &WebviewWindow, bounds: &Bounds, min_h: f64) {
    let _ = window.set_min_size(Some(LogicalSize::new(320.0, min_h)));
    let _ = window.set_size(LogicalSize::new(bounds.width, bounds.height));
    let _ = window.set_position(Position::Logical(LogicalPosition::new(bounds.x, bounds.y)));
}

fn current_monitor_logical_area(window: &WebviewWindow) -> Bounds {
    if let Ok(Some(m)) = window.current_monitor() {
        let scale = m.scale_factor().max(1.0);
        let wa = m.work_area();
        return Bounds {
            x: (wa.position.x as f64) / scale,
            y: (wa.position.y as f64) / scale,
            width: (wa.size.width as f64) / scale,
            height: (wa.size.height as f64) / scale,
        };
    }
    primary_logical_area(window)
}

fn slide_ribbon(app: &AppHandle, state: &AppState, open: bool, animate: bool) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    state.ribbon_open.store(open, Ordering::Relaxed);
    let _ = app.emit("ribbon-state", open);
    let Some(cur) = current_logical_bounds(&win) else {
        return;
    };
    let area = current_monitor_logical_area(&win);
    let target_x = if open {
        area.x + area.width - cur.width
    } else {
        area.x + area.width - 20.0
    };
    let y = cur.y.clamp(area.y, (area.y + area.height - cur.height).max(area.y));
    win_desktop::set_topmost(&win, open);
    if !open {
        win_desktop::lower_window(&win);
    }

    let gen_id = state.ribbon_gen.fetch_add(1, Ordering::Relaxed) + 1;
    if !animate || (cur.x - target_x).abs() < 2.0 {
        state.resizing_panel.store(true, Ordering::SeqCst);
        let _ = win.set_position(Position::Logical(LogicalPosition::new(target_x, y)));
        state.resizing_panel.store(false, Ordering::SeqCst);
        return;
    }

    let app_clone = app.clone();
    let ribbon_gen = state.ribbon_gen.clone();
    let start_x = cur.x;
    std::thread::spawn(move || {
        let steps = 7;
        for step in 1..=steps {
            if ribbon_gen.load(Ordering::Relaxed) != gen_id {
                return;
            }
            let t = (step as f64) / (steps as f64);
            let ease = 1.0 - (1.0 - t).powi(3);
            let nx = start_x + (target_x - start_x) * ease;
            let app_inner = app_clone.clone();
            let _ = app_clone.run_on_main_thread(move || {
                if let Some(st) = app_inner.try_state::<AppState>() {
                    if let Some(w) = app_inner.get_webview_window("main") {
                        st.resizing_panel.store(true, Ordering::SeqCst);
                        let _ = w.set_position(Position::Logical(LogicalPosition::new(nx, y)));
                        st.resizing_panel.store(false, Ordering::SeqCst);
                    }
                }
            });
            std::thread::sleep(Duration::from_millis(14));
        }
    });
}

fn open_widget(app: &AppHandle, state: &AppState) {
    state.wanted.store(true, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("main") {
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
        let _ = win.show();
        let _ = win.set_focus();
    }
    if state.edge_dock.load(Ordering::Relaxed) {
        slide_ribbon(app, state, true, true);
    }
}

fn minimize_widget(app: &AppHandle, state: &AppState) {
    state.wanted.store(false, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
}

fn toggle_widget(app: &AppHandle, state: &AppState) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false);
        if visible && win.is_focused().unwrap_or(false) {
            minimize_widget(app, state);
        } else {
            open_widget(app, state);
        }
    }
}

fn refresh_update_menu(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let item_opt = state.update_menu_item.lock().unwrap().clone();
    let Some(item) = item_opt else {
        return;
    };
    let guard = state.update_state.lock().unwrap();
    if let Some(ref ready) = guard.ready {
        let _ = item.set_text(format!("Restart and install v{}", ready.version));
        let _ = item.set_enabled(true);
    } else if guard.checking {
        let _ = item.set_text("Checking for updates…");
        let _ = item.set_enabled(false);
    } else {
        let _ = item.set_text("Check for updates");
        let _ = item.set_enabled(true);
    }
}

#[tauri::command]
fn load_state(state: State<'_, AppState>) -> LoadPayload {
    let notes = state.notes.lock().unwrap().clone();
    let storage_error = state.storage_error.lock().unwrap().clone();
    let settings = state.settings.lock().unwrap().clone();
    LoadPayload {
        notes,
        storage_error,
        glass: state.glass,
        startup: settings.startup.unwrap_or(true),
        panel_mode: settings
            .panel_mode
            .unwrap_or_else(|| "compact".to_string()),
        locked: settings.locked.unwrap_or(false),
        layout_mode: settings
            .layout_mode
            .unwrap_or_else(|| "stream".to_string()),
        theme: settings
            .theme
            .unwrap_or_else(|| "liquid-glass".to_string()),
        accent: settings
            .accent
            .unwrap_or_else(|| "default".to_string()),
        font_style: settings
            .font_style
            .unwrap_or_else(|| "editorial".to_string()),
        edge_dock: settings.edge_dock.unwrap_or(false),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn save_notes(state: State<'_, AppState>, payload: NotesFile) -> Result<Vec<Note>, String> {
    let err = state.storage_error.lock().unwrap().clone();
    if !err.is_empty() {
        return Err(err);
    }
    let saved = persist_notes(&state.data_dir, payload)?;
    *state.notes.lock().unwrap() = saved.clone();
    Ok(saved)
}

#[tauri::command]
fn save_media(
    state: State<'_, AppState>,
    note_id: String,
    slot: String,
    ext: String,
    data_b64: String,
) -> Result<String, String> {
    let err = state.storage_error.lock().unwrap().clone();
    if !err.is_empty() {
        return Err(err);
    }
    let media = media_dir(&state.data_dir);
    save_media_b64(&media, &note_id, &slot, &ext, &data_b64)
}

#[tauri::command]
fn load_media(state: State<'_, AppState>, ref_str: String) -> Result<Response, String> {
    let media = media_dir(&state.data_dir);
    let bytes = read_media_bytes(&media, &ref_str)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn set_panel_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<String, String> {
    if !matches!(mode.as_str(), "peek" | "compact" | "expanded") {
        return Err("Unknown panel size.".into());
    }
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window unavailable.".to_string())?;
    let mut settings = state.settings.lock().unwrap();
    let old_mode = settings
        .panel_mode
        .clone()
        .unwrap_or_else(|| "compact".to_string());
    if old_mode == mode {
        return Ok(mode);
    }
    let anchor = current_logical_bounds(&win);
    if let Some(ref anc) = anchor {
        settings.panel_bounds.insert(old_mode, anc.clone());
    }
    let bounds = place_bounds(&win, &settings, &mode, anchor.as_ref());
    settings.panel_mode = Some(mode.clone());
    let (_, _, min_h) = panel_defaults(&mode);
    state.resizing_panel.store(true, Ordering::SeqCst);
    apply_bounds(&win, &bounds, min_h);
    if let Some(actual) = current_logical_bounds(&win) {
        settings.panel_bounds.insert(mode.clone(), actual);
    } else {
        settings.panel_bounds.insert(mode.clone(), bounds);
    }
    state.resizing_panel.store(false, Ordering::SeqCst);
    write_settings(&state.data_dir, &settings)?;
    drop(settings);
    if state.edge_dock.load(Ordering::Relaxed) {
        slide_ribbon(&app, &state, true, false);
    }
    Ok(mode)
}

#[tauri::command]
fn set_locked(state: State<'_, AppState>, locked: bool) -> Result<bool, String> {
    let mut settings = state.settings.lock().unwrap();
    settings.locked = Some(locked);
    write_settings(&state.data_dir, &settings)?;
    if let Some(ref item) = *state.lock_menu_item.lock().unwrap() {
        let _ = item.set_checked(locked);
    }
    Ok(locked)
}

#[tauri::command]
fn set_startup(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    win_desktop::set_startup(enabled);
    let mut settings = state.settings.lock().unwrap();
    settings.startup = Some(enabled);
    write_settings(&state.data_dir, &settings)
}

#[tauri::command]
fn set_ui_prefs(state: State<'_, AppState>, prefs: UiPrefsPayload) -> Result<(), String> {
    let mut settings = state.settings.lock().unwrap();
    settings.layout_mode = Some(prefs.layout_mode);
    settings.theme = Some(prefs.theme);
    settings.accent = Some(prefs.accent);
    settings.font_style = Some(prefs.font_style);
    write_settings(&state.data_dir, &settings)
}

#[tauri::command]
fn set_edge_dock(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    state.edge_dock.store(enabled, Ordering::Relaxed);
    {
        let mut settings = state.settings.lock().unwrap();
        settings.edge_dock = Some(enabled);
        write_settings(&state.data_dir, &settings)?;
    }
    if let Some(ref item) = *state.ribbon_menu_item.lock().unwrap() {
        let _ = item.set_checked(enabled);
    }
    if enabled {
        slide_ribbon(&app, &state, true, true);
    } else if let Some(win) = app.get_webview_window("main") {
        win_desktop::set_topmost(&win, false);
        let settings = state.settings.lock().unwrap();
        let mode = settings
            .panel_mode
            .clone()
            .unwrap_or_else(|| "compact".to_string());
        let (_, _, min_h) = panel_defaults(&mode);
        let bounds = place_bounds(&win, &settings, &mode, None);
        state.resizing_panel.store(true, Ordering::SeqCst);
        apply_bounds(&win, &bounds, min_h);
        state.resizing_panel.store(false, Ordering::SeqCst);
        win_desktop::lower_window(&win);
        let _ = app.emit("ribbon-state", true);
    }
    Ok(enabled)
}

#[tauri::command]
fn set_ribbon_open(app: AppHandle, state: State<'_, AppState>, open: bool) {
    if !state.edge_dock.load(Ordering::Relaxed) || state.dialog_open.load(Ordering::Relaxed) {
        return;
    }
    slide_ribbon(&app, &state, open, true);
}

#[tauri::command]
fn minimize_to_tray(app: AppHandle, state: State<'_, AppState>) {
    minimize_widget(&app, &state);
}

#[tauri::command]
async fn backup_export(app: AppHandle, state: State<'_, AppState>) -> Result<BackupResult, String> {
    let err = state.storage_error.lock().unwrap().clone();
    if !err.is_empty() {
        return Err(err);
    }
    let notes = state.notes.lock().unwrap().clone();
    let media = media_dir(&state.data_dir);
    state.dialog_open.store(true, Ordering::SeqCst);
    let dialog_flag = state.dialog_open.clone();
    let app_clone = app.clone();

    let res = tauri::async_runtime::spawn_blocking(move || -> Result<BackupResult, String> {
        let picked = app_clone
            .dialog()
            .file()
            .set_title("Export Daydesk backup")
            .set_file_name("daydesk-backup.json")
            .add_filter("Daydesk backup", &["json"])
            .blocking_save_file();
        let Some(fp) = picked else {
            return Ok(BackupResult {
                canceled: true,
                notes: None,
            });
        };
        let path = match fp {
            tauri_plugin_dialog::FilePath::Path(p) => p,
            _ => return Err("Unsupported file path.".to_string()),
        };
        let hydrated = hydrate_notes_for_backup(&notes, &media);
        let payload = NotesFile {
            version: 1,
            notes: hydrated,
        };
        let json = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
        atomic_write_bytes(&path, &json)?;
        Ok(BackupResult {
            canceled: false,
            notes: None,
        })
    })
    .await
    .map_err(|e| e.to_string())?;

    dialog_flag.store(false, Ordering::SeqCst);
    res
}

#[tauri::command]
async fn backup_restore(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BackupResult, String> {
    state.dialog_open.store(true, Ordering::SeqCst);
    let dialog_flag = state.dialog_open.clone();
    let app_clone = app.clone();

    let picked_res = tauri::async_runtime::spawn_blocking(move || -> Result<Option<NotesFile>, String> {
        let picked = app_clone
            .dialog()
            .file()
            .set_title("Restore Daydesk backup")
            .add_filter("Daydesk backup", &["json"])
            .blocking_pick_file();
        let Some(fp) = picked else {
            return Ok(None);
        };
        let path = match fp {
            tauri_plugin_dialog::FilePath::Path(p) => p,
            _ => return Err("Unsupported file path.".to_string()),
        };
        let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let parsed: NotesFile = serde_json::from_str(&raw)
            .map_err(|_| "This file is not a valid Daydesk backup.".to_string())?;
        validate_notes_file(&parsed)?;

        let confirmed = app_clone
            .dialog()
            .message(format!(
                "Replace your current notes with this backup?\n\nThe backup contains {} notes, including archived and trashed notes.",
                parsed.notes.len()
            ))
            .title("Restore Daydesk backup")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Restore backup".into(),
                "Cancel".into(),
            ))
            .blocking_show();

        if !confirmed {
            return Ok(None);
        }
        Ok(Some(parsed))
    })
    .await
    .map_err(|e| e.to_string())?;

    dialog_flag.store(false, Ordering::SeqCst);

    let Some(parsed) = picked_res? else {
        return Ok(BackupResult {
            canceled: true,
            notes: None,
        });
    };

    if !state.storage_error.lock().unwrap().is_empty() {
        backup_unreadable_notes(&state.data_dir);
    }
    let saved = persist_notes(&state.data_dir, parsed)?;
    *state.notes.lock().unwrap() = saved.clone();
    *state.storage_error.lock().unwrap() = String::new();
    Ok(BackupResult {
        canceled: false,
        notes: Some(saved),
    })
}

#[tauri::command]
async fn export_png(
    app: AppHandle,
    state: State<'_, AppState>,
    filename: String,
    data_b64: String,
) -> Result<bool, String> {
    let clean_b64 = data_b64
        .split_once(";base64,")
        .map(|(_, b)| b)
        .unwrap_or(&data_b64)
        .to_string();
    let bytes = B64.decode(clean_b64.trim()).map_err(|e| e.to_string())?;
    state.dialog_open.store(true, Ordering::SeqCst);
    let dialog_flag = state.dialog_open.clone();
    let app_clone = app.clone();

    let res = tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let safe_name = if filename.trim().is_empty() {
            "daydesk-postcard.png".to_string()
        } else {
            filename
        };
        let picked = app_clone
            .dialog()
            .file()
            .set_title("Export note postcard")
            .set_file_name(&safe_name)
            .add_filter("PNG Image", &["png"])
            .blocking_save_file();
        let Some(fp) = picked else {
            return Ok(false);
        };
        let path = match fp {
            tauri_plugin_dialog::FilePath::Path(p) => p,
            _ => return Err("Unsupported file path.".to_string()),
        };
        atomic_write_bytes(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?;

    dialog_flag.store(false, Ordering::SeqCst);
    res
}

#[tauri::command]
fn check_updates(app: AppHandle, state: State<'_, AppState>) {
    let ready = state.update_state.lock().unwrap().ready.is_some();
    if ready {
        open_widget(&app, &state);
        let _ = app.emit("prepare-update", ());
    } else {
        check_in_background(app.clone(), state.update_state.clone(), true, refresh_update_menu);
    }
}

#[tauri::command]
fn finish_update(app: AppHandle, state: State<'_, AppState>) {
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    state.quitting.store(true, Ordering::SeqCst);
    if !launch_installer_and_exit(&app, &state.update_state) {
        state.quitting.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
fn finish_close(app: AppHandle, state: State<'_, AppState>) {
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            let state = app.state::<AppState>();
            open_widget(app, &state);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    let state = app.state::<AppState>();
                    if shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, Code::KeyN) {
                        open_widget(app, &state);
                        let _ = app.emit("quick-note", ());
                    } else if shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, Code::KeyD) {
                        toggle_widget(app, &state);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = user_data_dir(&handle);
            let mut settings = read_settings(&data_dir);
            if settings.ui_version.unwrap_or(0) < 2 {
                settings.theme = Some("liquid-glass".to_string());
                settings.ui_version = Some(2);
                let _ = write_settings(&data_dir, &settings);
            }
            let (notes, storage_error) = load_notes_at_boot(&data_dir);

            win_desktop::set_startup(settings.startup.unwrap_or(true));

            let win = app
                .get_webview_window("main")
                .expect("main window missing");

            let glass = win_desktop::apply_window_material(&win);
            let locked = settings.locked.unwrap_or(false);
            let edge_dock_init = settings.edge_dock.unwrap_or(false);
            let wanted = Arc::new(AtomicBool::new(true));
            let quitting = Arc::new(AtomicBool::new(false));
            let dialog_open = Arc::new(AtomicBool::new(false));
            let edge_dock = Arc::new(AtomicBool::new(edge_dock_init));
            let ribbon_open = Arc::new(AtomicBool::new(true));
            let ribbon_gen = Arc::new(AtomicU64::new(0));
            let update_state = Arc::new(Mutex::new(UpdateState::default()));

            let open_item = MenuItemBuilder::with_id("open", "Open Daydesk").build(app)?;
            let quick_item = MenuItemBuilder::with_id("quick", "New quick note").build(app)?;
            let min_item = MenuItemBuilder::with_id("minimize", "Minimize to tray").build(app)?;
            let lock_item = CheckMenuItemBuilder::with_id("lock", "Lock widget position")
                .checked(locked)
                .build(app)?;
            let ribbon_item = CheckMenuItemBuilder::with_id("ribbon", "Screen-edge ribbon")
                .checked(edge_dock_init)
                .build(app)?;
            let update_item =
                MenuItemBuilder::with_id("update", "Check for updates").build(app)?;
            let close_item = MenuItemBuilder::with_id("close", "Close").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&open_item)
                .item(&quick_item)
                .item(&min_item)
                .separator()
                .item(&lock_item)
                .item(&ribbon_item)
                .separator()
                .item(&update_item)
                .separator()
                .item(&close_item)
                .build()?;

            let tray_icon = app.default_window_icon().cloned();
            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("Daydesk Notes")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        let state = app.state::<AppState>();
                        toggle_widget(app, &state);
                    }
                })
                .on_menu_event(|app, event| {
                    let state = app.state::<AppState>();
                    match event.id().as_ref() {
                        "open" => open_widget(app, &state),
                        "quick" => {
                            open_widget(app, &state);
                            let _ = app.emit("quick-note", ());
                        }
                        "minimize" => minimize_widget(app, &state),
                        "lock" => {
                            let next = {
                                let mut s = state.settings.lock().unwrap();
                                let next = !s.locked.unwrap_or(false);
                                s.locked = Some(next);
                                let _ = write_settings(&state.data_dir, &s);
                                next
                            };
                            if let Some(ref item) = *state.lock_menu_item.lock().unwrap() {
                                let _ = item.set_checked(next);
                            }
                            let _ = app.emit("lock-changed", next);
                        }
                        "ribbon" => {
                            let next = !state.edge_dock.load(Ordering::Relaxed);
                            let _ = set_edge_dock(app.clone(), state, next);
                            let _ = app.emit("edge-dock-changed", next);
                        }
                        "update" => {
                            let ready = state.update_state.lock().unwrap().ready.is_some();
                            if ready {
                                open_widget(app, &state);
                                let _ = app.emit("prepare-update", ());
                            } else {
                                check_in_background(
                                    app.clone(),
                                    state.update_state.clone(),
                                    true,
                                    refresh_update_menu,
                                );
                            }
                        }
                        "close" => {
                            let _ = app.emit("prepare-close", ());
                        }
                        _ => {}
                    }
                });

            if let Some(icon) = tray_icon {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            let mode = settings
                .panel_mode
                .clone()
                .unwrap_or_else(|| "compact".to_string());
            let (_, _, min_h) = panel_defaults(&mode);
            let bounds = place_bounds(&win, &settings, &mode, None);

            app.manage(AppState {
                data_dir,
                notes: Mutex::new(notes),
                settings: Mutex::new(settings),
                storage_error: Mutex::new(storage_error),
                glass,
                wanted: wanted.clone(),
                quitting: quitting.clone(),
                dialog_open: dialog_open.clone(),
                resizing_panel: AtomicBool::new(true),
                bounds_gen: Arc::new(AtomicU64::new(0)),
                edge_dock: edge_dock.clone(),
                ribbon_open: ribbon_open.clone(),
                ribbon_gen,
                update_state: update_state.clone(),
                update_menu_item: Mutex::new(Some(update_item)),
                lock_menu_item: Mutex::new(Some(lock_item)),
                ribbon_menu_item: Mutex::new(Some(ribbon_item)),
            });

            apply_bounds(&win, &bounds, min_h);
            app.state::<AppState>()
                .resizing_panel
                .store(false, Ordering::SeqCst);

            win_desktop::install_desktop_hook(handle.clone(), wanted, quitting, dialog_open);
            win_desktop::show_inactive(&win);
            if edge_dock_init {
                let st = app.state::<AppState>();
                slide_ribbon(&handle, &st, false, false);
            }

            let _ = app.global_shortcut().register(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT),
                Code::KeyN,
            ));
            let _ = app.global_shortcut().register(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT),
                Code::KeyD,
            ));

            // Silent background update check 5s after startup
            let upd_app = handle.clone();
            let upd_state = update_state;
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(5));
                check_in_background(upd_app, upd_state, false, refresh_update_menu);
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let Some(state) = app.try_state::<AppState>() else {
                return;
            };
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if !state.quitting.load(Ordering::Relaxed) {
                        api.prevent_close();
                    }
                }
                WindowEvent::Focused(false) => {
                    if state.wanted.load(Ordering::Relaxed)
                        && !state.dialog_open.load(Ordering::Relaxed)
                        && !state.quitting.load(Ordering::Relaxed)
                        && !state.edge_dock.load(Ordering::Relaxed)
                    {
                        if let Some(wv) = app.get_webview_window("main") {
                            win_desktop::lower_window(&wv);
                        }
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if state.resizing_panel.load(Ordering::Relaxed) {
                        return;
                    }
                    let gen_id = state.bounds_gen.fetch_add(1, Ordering::Relaxed) + 1;
                    let app_clone = app.clone();
                    let bounds_gen = state.bounds_gen.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(250));
                        if bounds_gen.load(Ordering::Relaxed) != gen_id {
                            return;
                        }
                        let st = app_clone.state::<AppState>();
                        if st.resizing_panel.load(Ordering::Relaxed) {
                            return;
                        }
                        if let Some(wv) = app_clone.get_webview_window("main") {
                            if let Some(actual) = current_logical_bounds(&wv) {
                                let mut settings = st.settings.lock().unwrap();
                                let mode = settings
                                    .panel_mode
                                    .clone()
                                    .unwrap_or_else(|| "compact".to_string());
                                settings.panel_bounds.insert(mode, actual);
                                let _ = write_settings(&st.data_dir, &settings);
                            }
                        }
                    });
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            save_notes,
            save_media,
            load_media,
            set_panel_mode,
            set_locked,
            set_startup,
            set_ui_prefs,
            set_edge_dock,
            set_ribbon_open,
            minimize_to_tray,
            backup_export,
            backup_restore,
            export_png,
            check_updates,
            finish_update,
            finish_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Daydesk Notes");
}
