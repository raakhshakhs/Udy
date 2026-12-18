# Daydesk Notes (v2.0.0 — Rust + WebView2 Atelier Edition)

Daydesk Notes is an ultra-lightweight (~6 MB) Windows desktop widget for offline notes, daily tasks, calligraphic sketches, and studio voice memos—built in **Rust** (`Tauri v2` + native Win32 desktop pinning & Windows 11 Acrylic).

## Highlights in v2.0.0

* **Rust + WebView2 Architecture**: Replaces the ~405 MB Electron/Chromium runtime with a single lightweight binary using Windows' built-in WebView2 and event-driven Win32 `SetWinEventHook` desktop pinning (0% idle polling CPU).
* **Zero-Lag Media Storage**: Drawings and audio recordings offload cleanly to `%APPDATA%\Daydesk Notes\media\` while keeping `notes.json` compact and portable across upgrades and backups.
* **Atelier Living Themes & Motion**:
  * **Circadian Atelier** (time-reactive dawn / daylight / golden / velvet palettes with live daylight solar arc & completion ring), plus **Crimson Parchment**, **Velvet Nocturne**, and **Botanical Blueprint**.
  * Tactile paper grain, cursor-tracking ambient card sheen, wax-seal pin badges, and spring choreography.
* **Creative Studio Features**:
  * **3 Panel Modes + Lock Position**: Peek Strip, Compact Widget, and Expanded Studio (with **Stream** or **Desk Pinboard** collage layout + drag reordering).
  * **Inline Smart Capture & Command Palette (`Ctrl+K`)**: Parse `#tags`, `!high`/`!med`/`!low` priorities, and natural dates (`today`, `tomorrow`, `friday`).
  * **4-Petal Radial Capture Orb**, **Calligraphic Velocity-Sensitive Sketch Canvas** (with Vellum/Dots/Ruled/Blueprint backdrops), **Studio Tape-Strip Audio Recorder** (live oscilloscope + waveform scrub + `1x/1.5x/2x`), **Inline 25m Focus Timers**, **Daily Rollover Banner**, and **Art Postcard PNG Export**.

## Installing or Updating

* **Existing users (v1.4.1)**: Right-click the Daydesk tray icon → **Check for updates** → **Restart and install update**. The installer cleanly replaces the legacy Electron files in `%LOCALAPPDATA%\Programs\daydesk-notes` while preserving all notes in `%APPDATA%\Daydesk Notes`.
* **Fresh install**: [View the latest release](https://github.com/raakhshakhs/Udy/releases/latest) and run `Daydesk-Notes-Setup-<version>-x64.exe`.
