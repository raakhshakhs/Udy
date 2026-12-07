const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, screen, globalShortcut } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { validate } = require('./model');
const os = require('node:os');
const windows = process.platform === 'win32';
const glass = windows && Number(os.release().split('.')[2]) >= 22621;
const icon = path.join(__dirname, windows ? 'icon.ico' : 'icon.png');
app.setName('Daydesk Notes');
if (windows) app.setAppUserModelId('app.daydesk.notes');

let widget, tray, quitting = false, wanted = true, settings = {}, notes = [];
let updater, updateReady = false, updateCheck;
async function offerRestart(version) {
  const answer = await dialog.showMessageBox({
    type: 'info', title: 'Daydesk Notes', message: 'Version ' + version + ' is ready.',
    detail: 'Your notes are saved first. Restart now to install?',
    buttons: ['Restart and install', 'Later'], defaultId: 0, cancelId: 1
  });
  if (answer.response === 0) { open(); widget.webContents.send('prepare-update'); }
}
let lower = () => {};
let desktopActive = () => false;
let storageError = '';

function file(name) {
  return path.join(app.getPath('userData'), name);
}
function read(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return fallback; }
}
function write(name, value) {
  const target = file(name);
  fs.writeFileSync(target + '.tmp', JSON.stringify(value), 'utf8');
  fs.renameSync(target + '.tmp', target);
}
function open() {
  if (!widget) return;
  wanted = true;
  if (widget.isMinimized()) widget.restore();
  widget.show();
  widget.focus();
}
function minimize() {
  wanted = false;
  widget.hide();
}
function installDesktopBehavior() {
  if (!windows) return;
  const user32 = require('koffi').load('user32.dll');
  const position = user32.func('int SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)');
  const foreground = user32.func('intptr_t GetForegroundWindow()');
  const className = user32.func('int GetClassNameW(intptr_t hwnd, _Out_ void *name, int size)');
  const hwnd = widget.getNativeWindowHandle().readBigUInt64LE();
  lower = () => position(hwnd, 1, 0, 0, 0, 0, 0x413);
  desktopActive = () => {
    const active = foreground();
    if (!active) return false;
    const buffer = Buffer.alloc(256);
    const length = className(active, buffer, 128);
    return ['Progman', 'WorkerW'].includes(buffer.toString('utf16le', 0, length * 2));
  };
  setInterval(() => {
    if (quitting || !wanted || dialogOpen) return;
    if (desktopActive() && (widget.isMinimized() || !widget.isVisible())) {
      if (widget.isMinimized()) widget.restore();
      else widget.showInactive();
      lower();
    }
  }, 700).unref();
}
let dialogOpen = false;
function refreshTrayMenu() {
  const menu = [
    { label: 'Open', click: open },
    { label: 'Minimize', click: minimize }
  ];
  if (updater) {
    menu.push({ type: 'separator' }, {
      label: updateReady ? 'Restart and install update' : 'Check for updates',
      enabled: !updateCheck,
      click: () => {
        if (updateReady) {
          open();
          widget.webContents.send('prepare-update');
        } else {
          void checkUpdates(true);
        }
      }
    });
  }
  menu.push({ type: 'separator' }, {
    label: 'Close', click: () => widget.webContents.send('prepare-close')
  });
  tray.setContextMenu(Menu.buildFromTemplate(menu));
}

async function checkUpdates(interactive = false) {
  if (updateCheck || updateReady) return;
  updateCheck = (async () => {
    try {
      const result = await updater.checkForUpdates();
      if (result?.downloadPromise) {
        if (interactive) tray.displayBalloon({ title: 'Daydesk update found', content: 'Downloading version ' + result.updateInfo.version + '…' });
        await result.downloadPromise;
        if (interactive && updateReady) await offerRestart(result.updateInfo.version);
      } else if (interactive) {
        await dialog.showMessageBox({
          title: 'Daydesk Notes', message: 'Daydesk Notes is up to date.',
          detail: 'Installed version ' + app.getVersion()
        });
      }
    } catch (error) {
      console.error('Daydesk update check failed', error);
      if (interactive) {
        await dialog.showMessageBox({
          type: 'error', title: 'Daydesk Notes', message: 'Could not check for updates.',
          detail: 'Check your internet connection and try again from the tray menu.\n\n' + String(error?.message || error).split('\n')[0].slice(0, 200)
        });
      }
    }
  })();
  refreshTrayMenu();
  try { await updateCheck; }
  finally {
    updateCheck = undefined;
    if (!quitting) refreshTrayMenu();
  }
}

function installTray() {
  tray = new Tray(icon);
  tray.setToolTip('Daydesk Notes');
  if (windows && app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    updater = require('electron-updater').autoUpdater;
    updater.autoInstallOnAppQuit = false;
    updater.on('update-downloaded', info => {
      updateReady = true;
      tray.displayBalloon({
        title: 'Daydesk update ready',
        content: 'Version ' + info.version + ' is ready. Right-click the tray icon to restart and install.'
      });
    });
    setTimeout(() => { if (!quitting) void checkUpdates(); }, 5000).unref();
  }
  refreshTrayMenu();
  tray.on('double-click', open);
}
function startup(value) {
  if (windows && app.isPackaged) app.setLoginItemSettings({ openAtLogin: value, path: process.execPath });
}
const panelSizes = {
  compact: { width: 354, height: 500 },
  expanded: { width: 460, height: 725 }
};
let resizingPanel = false;
function place(mode, anchor) {
  const primary = screen.getPrimaryDisplay().workArea;
  const saved = settings.panelBounds?.[mode] || (mode === 'expanded' ? settings.bounds : undefined);
  const visibleArea = bounds => bounds && screen.getAllDisplays().map(display => display.workArea)
    .find(area => bounds.x >= area.x && bounds.x + 100 <= area.x + area.width &&
      bounds.y >= area.y && bounds.y + 40 <= area.y + area.height);
  const savedArea = visibleArea(saved);
  const area = savedArea || visibleArea(anchor) || primary;
  const size = savedArea ? saved : panelSizes[mode];
  const width = Math.min(Math.max(size.width, 320), area.width);
  const height = Math.min(Math.max(size.height, 370), area.height);
  const x = savedArea ? saved.x : anchor ? anchor.x + anchor.width - width : area.x + area.width - width - 18;
  const y = savedArea ? saved.y : anchor ? anchor.y : area.y + 18;
  return {
    width, height,
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height))
  };
}
function boot() {
  try { settings = read('settings.json', {}); } catch (error) { console.error(error); }
  try { notes = validate(read('notes.json', { version: 1, notes: [] })).notes; }
  catch (error) { storageError = 'The notes file could not be read. Restore a backup to resume saving.'; console.error(error); }
  startup(settings.startup !== false);

  widget = new BrowserWindow({
    ...place(settings.panelMode || 'compact', settings.bounds), minWidth: 320, minHeight: 370, frame: false, skipTaskbar: true,
    show: false, icon,
    ...(glass ? { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' } : { backgroundColor: '#faf6f7' }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true }
  });
  widget.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  widget.webContents.on('will-navigate', event => event.preventDefault());
  const session = widget.webContents.session;
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    contents === widget.webContents && permission === 'media' && details.mediaType === 'audio');
  session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(contents === widget.webContents && permission === 'media' &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'));

  widget.on('close', event => { if (!quitting) event.preventDefault(); });
  widget.on('session-end', () => { quitting = true; });
  widget.on('blur', () => { if (wanted && !dialogOpen) lower(); });
  for (const event of ['move', 'resize']) {
    widget.on(event, () => {
      if (resizingPanel) return;
      const mode = settings.panelMode || 'compact';
      settings.panelBounds ||= {};
      settings.panelBounds[mode] = widget.getBounds();
      try { write('settings.json', settings); } catch (error) { console.error(error); }
    });
  }
  try { installDesktopBehavior(); } catch (error) { console.error(error); }
  installTray();
  widget.once('ready-to-show', () => { widget.showInactive(); lower(); });
  widget.loadFile('index.html');
  globalShortcut.register('CommandOrControl+Alt+N', () => {
    open();
    widget.webContents.send('quick-note');
  });
}
function persist(payload) {
  const data = validate(payload);
  write('notes.json', data);
  notes = data.notes;
}

ipcMain.handle('load', () => ({ notes, storageError, glass, startup: settings.startup !== false, panelMode: settings.panelMode || 'compact' }));
ipcMain.handle('panel-mode', (_, mode) => {
  if (mode !== 'compact' && mode !== 'expanded') throw new Error('Unknown panel size.');
  const oldMode = settings.panelMode || 'compact';
  if (mode === oldMode) return mode;
  const anchor = widget.getBounds();
  const bounds = place(mode, anchor);
  settings.panelBounds ||= {};
  settings.panelBounds[oldMode] = anchor;
  settings.panelMode = mode;
  resizingPanel = true;
  try {
    widget.setBounds(bounds);
    settings.panelBounds[mode] = widget.getBounds();
    write('settings.json', settings);
  } finally { resizingPanel = false; }
  return mode;
});
ipcMain.handle('save', (_, value) => {
  if (storageError) throw new Error(storageError);
  persist(value);
});
ipcMain.handle('startup', (_, value) => {
  startup(Boolean(value));
  settings.startup = Boolean(value);
  write('settings.json', settings);
});
ipcMain.handle('backup', async (_, mode) => {
  dialogOpen = true;
  try {
    if (mode === 'export') {
      if (storageError) throw new Error(storageError);
      const result = await dialog.showSaveDialog(widget, {
        title: 'Export Daydesk backup', defaultPath: 'daydesk-backup.json',
        filters: [{ name: 'Daydesk backup', extensions: ['json'] }]
      });
      if (!result.canceled) fs.writeFileSync(result.filePath, JSON.stringify({ version: 1, notes }, null, 2));
      return { canceled: result.canceled };
    }
    if (mode !== 'restore') throw new Error('Unknown backup action.');
    const result = await dialog.showOpenDialog(widget, {
      title: 'Restore Daydesk backup', properties: ['openFile'],
      filters: [{ name: 'Daydesk backup', extensions: ['json'] }]
    });
    if (result.canceled) return { canceled: true };
    const restored = validate(JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8')));
    const confirmation = await dialog.showMessageBox(widget, {
      type: 'warning', message: 'Replace your current notes with this backup?',
      detail: `The backup contains ${restored.notes.length} notes, including archived and trashed notes.`,
      buttons: ['Cancel', 'Restore backup'], defaultId: 0, cancelId: 0
    });
    if (confirmation.response !== 1) return { canceled: true };
    if (storageError && fs.existsSync(file('notes.json'))) {
      fs.copyFileSync(file('notes.json'), file('notes-unreadable-' + Date.now() + '.json'));
    }
    persist(restored);
    storageError = '';
    return { notes };
  } finally { dialogOpen = false; }
});
ipcMain.on('finish-update', event => {
  if (event.sender !== widget?.webContents || !updateReady || quitting) return;
  quitting = true;
  updater.quitAndInstall(false, true);
});
ipcMain.on('finish-close', () => {
  quitting = true;
  app.quit();
});
if (!app.requestSingleInstanceLock()) app.exit();
else {
  app.on('second-instance', open);
  app.whenReady().then(boot);
}
