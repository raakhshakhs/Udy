use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteItem {
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    #[serde(rename = "type")]
    pub note_type: String,
    pub title: String,
    pub body: String,
    pub items: Vec<NoteItem>,
    pub labels: Vec<String>,
    pub color: String,
    pub due: String,
    pub pinned: bool,
    pub status: String,
    pub image: String,
    #[serde(default)]
    pub image_base: String,
    pub audio: String,
    pub updated: f64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub priority: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub backdrop: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sticker: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tape: String,
    #[serde(default)]
    pub habit_enabled: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub habit_dates: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotesFile {
    pub version: u32,
    pub notes: Vec<Note>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub startup: Option<bool>,
    pub panel_mode: Option<String>,
    #[serde(default)]
    pub panel_bounds: HashMap<String, Bounds>,
    pub bounds: Option<Bounds>,
    pub locked: Option<bool>,
    pub layout_mode: Option<String>,
    pub theme: Option<String>,
    pub accent: Option<String>,
    pub font_style: Option<String>,
    pub edge_dock: Option<bool>,
    pub ui_version: Option<u32>,
}

pub fn user_data_dir(app: &AppHandle) -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let dir = PathBuf::from(appdata).join("Daydesk Notes");
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn media_dir(data_dir: &Path) -> PathBuf {
    let dir = data_dir.join("media");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension(format!(
        "{}.tmp",
        target
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("dat")
    ));
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, target).map_err(|e| e.to_string())
}

pub fn read_settings(data_dir: &Path) -> Settings {
    let path = data_dir.join("settings.json");
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

pub fn write_settings(data_dir: &Path, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    atomic_write_bytes(&data_dir.join("settings.json"), &json)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn valid_due(due: &str) -> bool {
    if due.is_empty() {
        return true;
    }
    let b = due.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub fn is_safe_media_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && !name.contains('/')
        && !name.contains('\\')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn valid_media_field(val: &str, kind: &str) -> bool {
    if val.is_empty() {
        return true;
    }
    if let Some(rest) = val.strip_prefix("media://") {
        return is_safe_media_name(rest);
    }
    let prefix = format!("data:{kind}/");
    val.starts_with(&prefix) && val.contains(";base64,")
}

pub fn validate_notes_file(file: &NotesFile) -> Result<(), String> {
    if file.version != 1 {
        return Err("This file is not a valid Daydesk backup.".into());
    }
    let mut ids = HashSet::with_capacity(file.notes.len());
    for note in &file.notes {
        if !valid_id(&note.id) || !ids.insert(&note.id) {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !matches!(
            note.note_type.as_str(),
            "Text" | "List" | "Drawing" | "Audio"
        ) {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !matches!(
            note.color.as_str(),
            "cream" | "mint" | "lavender" | "peach" | "blue" | "sage" | "rose"
        ) {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !matches!(note.status.as_str(), "active" | "archive" | "trash") {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !note.updated.is_finite() || !valid_due(&note.due) {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !note.habit_dates.iter().all(|d| !d.is_empty() && valid_due(d)) {
            return Err("This file is not a valid Daydesk backup.".into());
        }
        if !valid_media_field(&note.image, "image")
            || !valid_media_field(&note.image_base, "image")
            || !valid_media_field(&note.audio, "audio")
        {
            return Err("This file is not a valid Daydesk backup.".into());
        }
    }
    Ok(())
}

fn extension_from_data_url(url: &str, fallback: &str) -> &'static str {
    let head = url.split(";base64,").next().unwrap_or("");
    let mime = head.strip_prefix("data:").unwrap_or("");
    let subtype = mime.split('/').nth(1).unwrap_or("").split(';').next().unwrap_or("");
    match subtype.to_ascii_lowercase().as_str() {
        "png" => "png",
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        "gif" => "gif",
        "svg+xml" => "svg",
        "webm" => "webm",
        "ogg" => "ogg",
        "mp4" => "m4a",
        _ => match fallback {
            "png" => "png",
            "webm" => "webm",
            _ => "bin",
        },
    }
}

fn mime_from_filename(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webm" => "audio/webm",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

fn extract_slot(field: &mut String, note_id: &str, slot: &str, fallback_ext: &str, media: &Path) -> Result<(), String> {
    if !field.starts_with("data:") {
        return Ok(());
    }
    let Some((_, b64)) = field.split_once(";base64,") else {
        return Err("Invalid media data URL.".into());
    };
    let bytes = B64.decode(b64.trim()).map_err(|e| e.to_string())?;
    let ext = extension_from_data_url(field, fallback_ext);
    let filename = format!("{note_id}-{slot}.{ext}");
    atomic_write_bytes(&media.join(&filename), &bytes)?;
    *field = format!("media://{filename}");
    Ok(())
}

pub fn extract_inline_media(notes: &mut [Note], media: &Path) -> Result<(), String> {
    for note in notes.iter_mut() {
        extract_slot(&mut note.image, &note.id, "image", "png", media)?;
        extract_slot(&mut note.image_base, &note.id, "base", "png", media)?;
        extract_slot(&mut note.audio, &note.id, "audio", "webm", media)?;
    }
    Ok(())
}

fn hydrate_slot(field: &str, media: &Path) -> String {
    let Some(name) = field.strip_prefix("media://") else {
        return field.to_string();
    };
    if !is_safe_media_name(name) {
        return String::new();
    }
    match fs::read(media.join(name)) {
        Ok(bytes) => {
            let mime = mime_from_filename(name);
            format!("data:{mime};base64,{}", B64.encode(bytes))
        }
        Err(_) => String::new(),
    }
}

pub fn hydrate_notes_for_backup(notes: &[Note], media: &Path) -> Vec<Note> {
    notes
        .iter()
        .map(|n| {
            let mut copy = n.clone();
            copy.image = hydrate_slot(&copy.image, media);
            copy.image_base = hydrate_slot(&copy.image_base, media);
            copy.audio = hydrate_slot(&copy.audio, media);
            copy
        })
        .collect()
}

pub fn cleanup_orphaned_media(notes: &[Note], media: &Path) {
    let mut keep = HashSet::new();
    for n in notes {
        for field in [&n.image, &n.image_base, &n.audio] {
            if let Some(name) = field.strip_prefix("media://") {
                keep.insert(name.to_string());
            }
        }
    }
    if let Ok(entries) = fs::read_dir(media) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                    if !name.ends_with(".tmp") && !keep.contains(name) {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

pub fn save_media_b64(
    media: &Path,
    note_id: &str,
    slot: &str,
    ext: &str,
    data_b64: &str,
) -> Result<String, String> {
    if !valid_id(note_id)
        || !matches!(slot, "image" | "base" | "audio")
        || !matches!(ext, "png" | "jpg" | "webp" | "webm" | "ogg")
    {
        return Err("Invalid media parameters.".into());
    }
    let clean_b64 = data_b64
        .split_once(";base64,")
        .map(|(_, b)| b)
        .unwrap_or(data_b64);
    let bytes = B64.decode(clean_b64.trim()).map_err(|e| e.to_string())?;
    let filename = format!("{note_id}-{slot}.{ext}");
    atomic_write_bytes(&media.join(&filename), &bytes)?;
    Ok(format!("media://{filename}"))
}

pub fn read_media_bytes(media: &Path, ref_str: &str) -> Result<Vec<u8>, String> {
    let name = ref_str.strip_prefix("media://").unwrap_or(ref_str);
    if !is_safe_media_name(name) {
        return Err("Invalid media reference.".into());
    }
    fs::read(media.join(name)).map_err(|e| e.to_string())
}

pub fn load_notes_at_boot(data_dir: &Path) -> (Vec<Note>, String) {
    let path = data_dir.join("notes.json");
    if !path.exists() {
        return (Vec::new(), String::new());
    }
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => {
            return (
                Vec::new(),
                "The notes file could not be read. Restore a backup to resume saving.".into(),
            );
        }
    };
    let mut parsed: NotesFile = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => {
            return (
                Vec::new(),
                "The notes file could not be read. Restore a backup to resume saving.".into(),
            );
        }
    };
    if validate_notes_file(&parsed).is_err() {
        return (
            Vec::new(),
            "The notes file could not be read. Restore a backup to resume saving.".into(),
        );
    }

    // Automatically offload inline base64 media from legacy Electron v1.4.1 notes.json
    let has_inline = parsed.notes.iter().any(|n| {
        n.image.starts_with("data:")
            || n.image_base.starts_with("data:")
            || n.audio.starts_with("data:")
    });
    if has_inline {
        let media = media_dir(data_dir);
        if extract_inline_media(&mut parsed.notes, &media).is_ok() {
            if let Ok(bytes) = serde_json::to_vec(&parsed) {
                let _ = atomic_write_bytes(&path, &bytes);
            }
        }
    }
    (parsed.notes, String::new())
}

pub fn persist_notes(data_dir: &Path, mut file: NotesFile) -> Result<Vec<Note>, String> {
    validate_notes_file(&file)?;
    let media = media_dir(data_dir);
    extract_inline_media(&mut file.notes, &media)?;
    let json = serde_json::to_vec(&file).map_err(|e| e.to_string())?;
    atomic_write_bytes(&data_dir.join("notes.json"), &json)?;
    cleanup_orphaned_media(&file.notes, &media);
    Ok(file.notes)
}

pub fn backup_unreadable_notes(data_dir: &Path) {
    let src = data_dir.join("notes.json");
    if src.exists() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let dst = data_dir.join(format!("notes-unreadable-{ts}.json"));
        let _ = fs::copy(src, dst);
    }
}
