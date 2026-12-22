# Daydesk Notes (v2.1.0 — Rust + WebView2 Atelier Edition)

Daydesk Notes is an ultra-lightweight (~2 MB installer) Windows desktop widget for offline notes, daily tasks, calligraphic sketches, habits, and studio voice memos—built in **Rust** (`Tauri v2` + native Win32 desktop pinning & Windows 11 Acrylic).

## Highlights in v2.1.0

* **Rust + WebView2 Architecture**: Single lightweight binary using Windows' built-in WebView2 and event-driven Win32 `SetWinEventHook` desktop pinning (0% idle polling CPU).
* **Hyper-Creative Tactile UI**:
  * **7 Visual Theme Swatches** (*Circadian Sky* with live clouds/stars/sunbeams, *Crimson Paper*, *Velvet Gold*, *Botanical Ink*, *Warm Kraft*, *Neon Glass*, *Retro Print*), **6 Accent Ink Dots**, and **3 Typography Feels** (*Editorial*, *Handwritten*, *Modern*).
  * **3D Card Hand-Tilt**, **Washi Tape Strips**, **Sticker Stamps**, **Folded Corners**, **3D Wax Seals**, **Card Unfold Editor Transitions**, and **Ink Sparkle Bursts**.
* **Creative Studio Features**:
  * **Screen-Edge Ribbon Mode** (auto-hides on the right monitor edge and glides out on hover), **Peek / Compact / Expanded** modes, **Desk Pinboard** collage with drag reordering, and **Position Lock**.
  * **Offline Cozy Focus Sounds** (procedural Web Audio *Rain*, *Fireplace*, and *Surf*), **Zen Spotlight Mode** with breathing hourglass ring, **7-Day Habit Pearl Chains**, **Spinning Cassette Reels** on voice notes, **Calligraphic Canvas**, and **PNG Art Postcard Export**.

## Installing or Updating

* **Existing users (v1.4.1)**: Right-click the Daydesk tray icon → **Check for updates** → **Restart and install update**. The installer cleanly replaces the legacy Electron files in `%LOCALAPPDATA%\Programs\daydesk-notes` while preserving all notes in `%APPDATA%\Daydesk Notes`.
* **Fresh install**: [View the latest release](https://github.com/raakhshakhs/Udy/releases/latest) and run `Daydesk-Notes-Setup-<version>-x64.exe`.
