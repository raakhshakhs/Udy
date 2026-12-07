# Releasing an update (no reinstall)

1. Change code. Bump "version" in package.json (e.g. 1.4.0 -> 1.4.1). Must be higher than installed.
2. git add -A && git commit -m "v1.4.1"
3. git tag v1.4.1 && git push && git push --tags
4. Wait ~5-8 min. GitHub Actions builds installer and publishes a Release on raakhshakhs/Udy
   (needs: Daydesk-Notes-Setup-<ver>-x64.exe, latest.yml, .blockmap).
5. On PC: tray icon -> "Check for updates". Downloads, then "Restart and install".

Rules: repo must be public. Keep appId "app.daydesk.notes" and productName "Daydesk Notes" unchanged,
or Windows installs a second copy instead of updating.
Manual alternative: set GH_TOKEN env var, run `npm install` then `npm run release`.
