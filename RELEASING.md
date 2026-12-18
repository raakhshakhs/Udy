# Releasing an update (no reinstall)

1. Update app code (`ui/`, `src-tauri/`) and bump `"version"` in:
   - `src-tauri/Cargo.toml`
   - `src-tauri/tauri.conf.json`
2. Commit and push to `main`:
   `git add -A && git commit -m "v2.0.0" && git push`
3. Wait for the `windows` CI check on `main` to pass, then tag and push:
   `git tag v2.0.0 && git push --tags`
4. GitHub Actions compiles the Rust release binary, builds `Daydesk-Notes-Setup-<ver>-x64.exe` via NSIS, generates `latest.yml`, and publishes the Release on `raakhshakhs/Udy`.
5. On Windows: tray icon → **Check for updates** → **Restart and install**.
