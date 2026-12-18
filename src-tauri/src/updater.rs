use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use semver::Version;
use sha2::{Digest, Sha512};
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const LATEST_YML_URL: &str =
    "https://github.com/raakhshakhs/Udy/releases/latest/download/latest.yml";
const RELEASE_DOWNLOAD_BASE: &str =
    "https://github.com/raakhshakhs/Udy/releases/latest/download/";

#[derive(Debug, Clone)]
pub struct ReadyUpdate {
    pub version: String,
    pub installer_path: PathBuf,
}

#[derive(Default)]
pub struct UpdateState {
    pub checking: bool,
    pub ready: Option<ReadyUpdate>,
}

struct LatestInfo {
    version: String,
    file_name: String,
    sha512: String,
}

fn parse_latest_yml(raw: &str) -> Result<LatestInfo, String> {
    let mut version = String::new();
    let mut file_name = String::new();
    let mut sha512 = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(v) = trimmed.strip_prefix("version:") {
            version = v.trim().trim_matches('\'').trim_matches('"').to_string();
        } else if let Some(p) = trimmed.strip_prefix("path:") {
            file_name = p.trim().trim_matches('\'').trim_matches('"').to_string();
        } else if file_name.is_empty() {
            if let Some(u) = trimmed.strip_prefix("- url:") {
                file_name = u.trim().trim_matches('\'').trim_matches('"').to_string();
            }
        }
        if let Some(s) = trimmed.strip_prefix("sha512:") {
            sha512 = s.trim().trim_matches('\'').trim_matches('"').to_string();
        }
    }
    if version.is_empty() || file_name.is_empty() || sha512.is_empty() {
        return Err("Invalid update manifest.".into());
    }
    Ok(LatestInfo {
        version,
        file_name,
        sha512,
    })
}

fn download_and_verify(info: &LatestInfo) -> Result<PathBuf, String> {
    if info.file_name.contains('/') || info.file_name.contains('\\') || info.file_name.contains("..") {
        return Err("Unsafe update filename.".into());
    }
    let url = format!("{RELEASE_DOWNLOAD_BASE}{}", info.file_name);
    let resp = ureq::get(&url)
        .set("User-Agent", "Daydesk-Notes-Updater")
        .call()
        .map_err(|e| format!("Download failed: {e}"))?;

    let dest = std::env::temp_dir().join(format!("daydesk-notes-setup-{}.exe", info.version));
    let mut reader = resp.into_reader();
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .map_err(|e| format!("Read failed: {e}"))?;

    let mut hasher = Sha512::new();
    hasher.update(&buf);
    let actual = B64.encode(hasher.finalize());
    if actual != info.sha512 {
        return Err("Update verification failed (SHA-512 mismatch).".into());
    }
    fs::write(&dest, &buf).map_err(|e| format!("Write failed: {e}"))?;
    Ok(dest)
}

pub fn check_in_background<F>(
    app: AppHandle,
    state: Arc<Mutex<UpdateState>>,
    interactive: bool,
    on_state_change: F,
) where
    F: Fn(&AppHandle) + Send + Sync + 'static,
{
    {
        let mut guard = state.lock().unwrap();
        if guard.checking || guard.ready.is_some() {
            return;
        }
        guard.checking = true;
    }
    on_state_change(&app);

    std::thread::spawn(move || {
        let current = Version::parse(env!("CARGO_PKG_VERSION")).unwrap_or_else(|_| Version::new(2, 0, 0));
        let outcome: Result<Option<ReadyUpdate>, String> = (|| {
            let text = ureq::get(LATEST_YML_URL)
                .set("User-Agent", "Daydesk-Notes-Updater")
                .call()
                .map_err(|e| format!("Could not reach update server: {e}"))?
                .into_string()
                .map_err(|e| format!("Could not read update manifest: {e}"))?;

            let info = parse_latest_yml(&text)?;
            let remote = Version::parse(info.version.trim_start_matches('v'))
                .map_err(|e| format!("Invalid remote version: {e}"))?;
            if remote <= current {
                return Ok(None);
            }
            let path = download_and_verify(&info)?;
            Ok(Some(ReadyUpdate {
                version: info.version,
                installer_path: path,
            }))
        })();

        {
            let mut guard = state.lock().unwrap();
            guard.checking = false;
            if let Ok(Some(ref ready)) = outcome {
                guard.ready = Some(ready.clone());
            }
        }
        on_state_change(&app);

        match outcome {
            Ok(Some(ready)) => {
                let _ = app.emit("update-ready", &ready.version);
                if interactive {
                    let msg = format!(
                        "Version {} is ready.\n\nYour notes are saved first. Restart now to install?",
                        ready.version
                    );
                    let yes = app
                        .dialog()
                        .message(msg)
                        .title("Daydesk Notes Update")
                        .kind(MessageDialogKind::Info)
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Restart and install".into(),
                            "Later".into(),
                        ))
                        .blocking_show();
                    if yes {
                        let _ = app.emit("prepare-update", ());
                    }
                }
            }
            Ok(None) => {
                if interactive {
                    let _ = app
                        .dialog()
                        .message(format!(
                            "Daydesk Notes is up to date.\n\nInstalled version {}",
                            env!("CARGO_PKG_VERSION")
                        ))
                        .title("Daydesk Notes")
                        .kind(MessageDialogKind::Info)
                        .blocking_show();
                }
            }
            Err(err) => {
                if interactive {
                    let _ = app
                        .dialog()
                        .message(format!(
                            "Could not check for updates.\n\nCheck your internet connection and try again.\n\n{err}"
                        ))
                        .title("Daydesk Notes")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                }
            }
        }
    });
}

pub fn launch_installer_and_exit(app: &AppHandle, state: &Arc<Mutex<UpdateState>>) -> bool {
    let ready = {
        let guard = state.lock().unwrap();
        guard.ready.clone()
    };
    let Some(ready) = ready else {
        return false;
    };
    if Command::new(&ready.installer_path)
        .args(["--updated", "--force-run", "/S"])
        .spawn()
        .is_ok()
    {
        app.exit(0);
        true
    } else {
        false
    }
}
