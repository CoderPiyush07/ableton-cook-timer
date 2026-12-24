'use strict';
const {
  app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, shell, globalShortcut, session,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { Tracker, formatHMS } = require('./lib/tracker');
const { parsePollJson, POLL_MARKER, PS_BOOTSTRAP, PS_POLL_COMMAND } = require('./lib/ableton');
const {
  DiscordPresence, buildActivity, sanitizeAssetKey, DEFAULT_ASSET_KEY,
  resolveDiscordAssetKey, resolveDiscordClientId,
  BUILT_IN_LOGO_URL, resolveBuiltInLogoUrl,
} = require('./lib/discord');
const {
  UPDATE_FEED_URL, isStoreBuild, initialUpdateState, reduceUpdateState,
} = require('./lib/updater');
const {
  FOCUS_SHORTCUT, FOCUS_SHORTCUT_LABEL, FocusGuard, psFocusWindowCommand,
} = require('./lib/focus');
const {
  PS_DEFAULT_BROWSER_COMMAND, parseBrowserJson,
} = require('./lib/browser');

app.setName('Cook with Ableton');
// CRITICAL (stats preservation): pin userData to the exact folder the
// portable build has always used — %APPDATA%\Ableton Cook Timer on Windows.
// KEEP this legacy folder name after the v1.4.0 rename to "Cook with
// Ableton": pinning makes stats immune to the productName change. The NSIS-installed build therefore
// reads the same cook-timer-data.json as the old portable zip build.
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'Ableton Cook Timer'));
} catch { /* fall back to Electron's default, which is the same folder */ }
const IS_WIN = process.platform === 'win32';
// Frameless in every build (public + Store, since v1.6.1): no native
// Windows header — the app's own topbar is the titlebar, with built-in
// minimize / maximize-restore / close controls at its right end.
const SIMULATION = !IS_WIN || process.env.ABLETON_SIM === '1';

let win = null;
let tray = null;
let tracker = null;
let discord = null;
let settings = {
  // Empty = use the embedded shared Discord application (automatic for
  // end users). Only set when a custom ID is saved in Advanced settings.
  discordClientId: '',
  // Empty = built-in logo URL is sent as large_image. Only set when a
  // developer explicitly saves an art-asset key or image URL in Advanced.
  discordAssetKey: DEFAULT_ASSET_KEY,
  discordAssetKeyExplicit: false,
  alwaysOnTop: false,
  startOnLogin: false,
  hideToTray: true,
  // Plugin search: on by default, footer toggle turns the
  // Ctrl+Shift+Space shortcut off.
  pluginSearch: true,
  pluginFavourites: [],
  pluginAutoOpen: true,
};
let saveTimer = null;
let quitting = false;
// Focus Mode: intentionally NOT persisted — always starts OFF on launch so
// a restart/crash can never leave the user locked out of their own PC.
const focusGuard = new FocusGuard();
if (SIMULATION && process.env.SIM_BROWSER) {
  // Dev/screenshot only: pretend this exe is the detected default browser.
  const { resolveDefaultBrowser } = require('./lib/browser');
  const simBrowser = resolveDefaultBrowser({
    progId: '',
    openCommand: `"C:\\Browsers\\${process.env.SIM_BROWSER}.exe" -- "%1"`,
  });
  if (simBrowser) focusGuard.setBrowser(simBrowser);
}
let focusShortcutOk = false; // did globalShortcut registration succeed?
let focusPollTimer = null; // faster foreground polling while focus is on
let browserRefreshTimer = null; // re-detect default browser while focus is on
let browserDetectBusy = false;
let focusOverlayActive = false; // window currently raised as focus overlay
let lastSample = null; // most recent foreground sample from the helper
// Built-in Discord logo: hardcoded fallback immediately, refreshed once at
// startup from Discord's public application endpoint (non-blocking) so an
// App Icon change in the developer portal reaches every user.
let builtInLogoUrl = BUILT_IN_LOGO_URL;

// Simulation state (non-Windows dev/test only).
const sim = { abletonOpen: false, focused: false };
if (SIMULATION && process.env.SIM_STATE === 'cooking') {
  sim.abletonOpen = true; sim.focused = true;
} else if (SIMULATION && process.env.SIM_STATE === 'paused') {
  sim.abletonOpen = true; sim.focused = false;
}

// ---------- persistence ----------
function dataFile() {
  return path.join(app.getPath('userData'), 'cook-timer-data.json');
}
function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      if (raw.settings) {
        settings = { ...settings, ...raw.settings };
        // Migrate the old automatic "ableton" asset key (which points at a
        // non-existent art asset and blanks the logo) to empty/built-in
        // logo, unless it was explicitly saved by this version.
        settings.discordAssetKey = resolveDiscordAssetKey(
          settings.discordAssetKey, !!settings.discordAssetKeyExplicit);
        if (!settings.discordAssetKey) settings.discordAssetKeyExplicit = false;
      }
      return raw.tracker || {};
    }
  } catch { /* first run */ }
  return {};
}
function saveData() {
  try {
    fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
    fs.writeFileSync(dataFile(), JSON.stringify({ tracker: tracker.serialize(), settings }, null, 2));
  } catch { /* disk hiccup: keep running, next save retries */ }
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveData(); }, 3000);
}

// ---------- state pushed to renderer ----------
function fullState() {
  return {
    ...tracker.snapshot(),
    settings: { ...settings },
    discordUsingDefault: !String(settings.discordClientId || '').trim(),
    discordStatus: discord ? discord.status : 'connecting',
    simulation: SIMULATION,
    customTitlebar: true,
    windowMaximized: !!(win && !win.isDestroyed() && win.isMaximized()),
    sim: { ...sim },
    focus: {
      ...focusGuard.snapshot(),
      shortcut: FOCUS_SHORTCUT_LABEL,
      shortcutOk: focusShortcutOk,
    },
  };
}
function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('state', fullState());
  if (tray) {
    const s = tracker.snapshot();
    const label = s.status === 'cooking' ? 'cooking'
      : s.status === 'paused' ? 'paused' : 'Ableton closed';
    tray.setToolTip(`Cook with Ableton — ${label} • session ${formatHMS(s.sessionMs)} • today ${formatHMS(s.todayMs)}${focusGuard.on ? ` • Focus mode on (${FOCUS_SHORTCUT_LABEL} to exit)` : ''}`);
  }
}

// ---------- auto-update (electron-updater, generic feed) ----------
// Feed config lives in lib/updater.js (UPDATE_FEED_URL) + package.json
// build.publish. Only the packaged Windows installer can self-update;
// dev/portable runs report "unsupported" and never crash.
// Microsoft Store (AppX/MSIX) builds are the exception: the Store
// delivers updates itself, so electron-updater is never initialised
// there (process.windowsStore is set by Electron for Store installs)
// and the update UI stays hidden. NSIS/GitHub build is unchanged.
const IS_STORE_BUILD = isStoreBuild(process);
let autoUpdater = null;
let updateState = initialUpdateState(
  app.getVersion(), app.isPackaged && process.platform === 'win32', IS_STORE_BUILD);

function setUpdateState(event) {
  updateState = reduceUpdateState(updateState, event);
  if (win && !win.isDestroyed()) win.webContents.send('update-state', updateState);
  return updateState;
}

function setupAutoUpdater() {
  if (IS_STORE_BUILD) return; // Store handles updates; never load electron-updater
  if (!app.isPackaged || process.platform !== 'win32') return;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    autoUpdater = null;
    return;
  }
  autoUpdater.autoDownload = false; // user clicks "Update now" first
  autoUpdater.autoInstallOnAppQuit = true; // downloaded update applies on quit too
  autoUpdater.allowDowngrade = false;
  try { autoUpdater.setFeedURL({ provider: 'generic', url: UPDATE_FEED_URL }); } catch { /* app-update.yml already has it */ }
  autoUpdater.on('checking-for-update', () => { /* state set by caller */ });
  autoUpdater.on('update-available', (info) => {
    setUpdateState({ type: 'available', version: info && info.version, notes: info && info.releaseNotes });
    if (win && !win.isDestroyed() && !win.isVisible()) {
      // Don't yank the window forward; the banner waits in the app and
      // the tray tooltip stays as-is. Manual check re-shows it.
    }
  });
  autoUpdater.on('update-not-available', () => setUpdateState({ type: 'not-available' }));
  autoUpdater.on('download-progress', (p) => {
    setUpdateState({ type: 'downloading', percent: p && p.percent });
  });
  autoUpdater.on('update-downloaded', (info) => {
    setUpdateState({ type: 'downloaded', version: info && info.version });
  });
  autoUpdater.on('error', () => {
    // Auto-check failures (offline etc.) stay silent in the UI; only a
    // manual check surfaces a gentle message (renderer decides by flag).
    setUpdateState({ type: 'error', message: 'Couldn’t check for updates. Check your connection and try again.' });
  });
}

async function checkForUpdates(manual) {
  if (IS_STORE_BUILD) return updateState; // terminal 'store' state; UI hidden
  if (!autoUpdater) return updateState;
  if (updateState.status === 'downloading' || updateState.status === 'downloaded') {
    return updateState; // already in flight / ready — just show the banner
  }
  if (updateState.status === 'available' && manual) {
    // Already know about it: re-show instantly instead of re-checking.
    if (win && !win.isDestroyed()) win.webContents.send('update-state', updateState);
    return updateState;
  }
  setUpdateState({ type: 'checking', manual });
  try {
    await autoUpdater.checkForUpdates();
  } catch {
    setUpdateState({ type: 'error', message: 'Couldn’t check for updates. Check your connection and try again.' });
  }
  return updateState;
}

async function downloadUpdate() {
  if (!autoUpdater || updateState.status !== 'available') return updateState;
  setUpdateState({ type: 'downloading', percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
  } catch {
    setUpdateState({ type: 'error', message: 'Update download failed. Check your connection and try again.' });
  }
  return updateState;
}

function installUpdate() {
  if (!autoUpdater || updateState.status !== 'downloaded') return false;
  // Force a real quit: bypass hide-to-tray, save stats, drop the tray so
  // nothing keeps the process (or its files) alive during install.
  quitting = true;
  setFocusMode(false); // never bounce the installer window
  try { globalShortcut.unregisterAll(); } catch { /* noop */ }
  if (tracker) saveData();
  if (discord) discord.destroy();
  if (ps) { try { ps.kill(); } catch { /* noop */ } }
  if (tray) { try { tray.destroy(); } catch { /* noop */ } tray = null; }
  // isSilent=true (one-click NSIS), isForceRunAfter=true (relaunch updated app)
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
  return true;
}

// ---------- Windows detection via persistent PowerShell ----------
let ps = null;
let psBuffer = '';
let psAwaitingSince = 0;
let psReady = false;
let psRestartTimer = null;
let psFailures = 0;
let psReadyTimer = null;
let useOneShot = false; // fallback: one powershell.exe per poll
let oneShotBusy = false;

function startPowerShell() {
  if (!IS_WIN || ps || useOneShot) return;
  psBuffer = '';
  psReady = false;
  psAwaitingSince = 0;
  try {
    // Persistent session: commands are written to stdin line by line,
    // answers come back on stdout prefixed with POLL_MARKER.
    ps = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-InputFormat', 'Text', '-OutputFormat', 'Text', '-Command', '-'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    ps = null;
    schedulePsRestart();
    return;
  }
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data', onPsData);
  ps.stderr.on('data', () => { /* ignore helper noise */ });
  ps.on('error', onPsGone);
  ps.on('exit', onPsGone);
  try { ps.stdin.write(PS_BOOTSTRAP + '\r\n'); } catch { /* handled by exit */ }
  // If READY never arrives, this helper mode isn't working on this PC:
  // kill it, and after 2 failures fall back to one-shot polling.
  psReadyTimer = setTimeout(() => {
    if (!psReady && ps) { try { ps.kill(); } catch { /* noop */ } }
  }, 8000);
}
function onPsGone() {
  if (!ps && !psReady) return; // duplicate error+exit events
  const wasReady = psReady;
  ps = null;
  psReady = false;
  if (psReadyTimer) { clearTimeout(psReadyTimer); psReadyTimer = null; }
  if (!wasReady && !quitting) {
    psFailures += 1;
    if (psFailures >= 2) useOneShot = true;
  }
  // Detection is down: pause counting rather than guess (never overcount,
  // and don't reset the session — Ableton may still be open).
  tracker.pauseUnknown(Date.now());
  pushState();
  schedulePsRestart();
}
function schedulePsRestart() {
  if (psRestartTimer || quitting) return;
  psRestartTimer = setTimeout(() => { psRestartTimer = null; startPowerShell(); }, 3000);
}
function onPsData(chunk) {
  psBuffer += chunk;
  let idx;
  while ((idx = psBuffer.indexOf('\n')) >= 0) {
    const line = psBuffer.slice(0, idx).trim();
    psBuffer = psBuffer.slice(idx + 1);
    if (!line.startsWith(POLL_MARKER)) continue;
    const body = line.slice(POLL_MARKER.length);
    if (body === 'READY') {
      psReady = true;
      psFailures = 0;
      if (psReadyTimer) { clearTimeout(psReadyTimer); psReadyTimer = null; }
      continue;
    }
    psAwaitingSince = 0;
    const sample = parsePollJson(body);
    if (sample) {
      lastSample = sample;
      tracker.update(sample, Date.now());
      enforceFocus(sample);
      afterTick();
    }
  }
}
function oneShotPoll() {
  if (oneShotBusy) return;
  oneShotBusy = true;
  const script = PS_BOOTSTRAP + '\r\n' + PS_POLL_COMMAND;
  execFile('powershell.exe',
    ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: 8000 },
    (err, stdout) => {
      oneShotBusy = false;
      if (err || !stdout) { tracker.pauseUnknown(Date.now()); pushState(); return; }
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith(POLL_MARKER)) continue;
        const sample = parsePollJson(trimmed.slice(POLL_MARKER.length));
        if (sample) {
          lastSample = sample;
          tracker.update(sample, Date.now());
          enforceFocus(sample);
          afterTick();
        }
      }
    });
}
function pollPowerShell() {
  if (useOneShot) { oneShotPoll(); return; }
  if (!ps || !psReady) return;
  if (psAwaitingSince && Date.now() - psAwaitingSince > 4000) {
    // Helper wedged: kill it; onPsGone restarts and pauses counting.
    try { ps.kill(); } catch { /* noop */ }
    return;
  }
  if (psAwaitingSince) return; // previous poll still in flight
  psAwaitingSince = Date.now();
  try { ps.stdin.write(PS_POLL_COMMAND + '\r\n'); } catch { onPsGone(); }
}

// ---------- Focus Mode ----------
// Only Ableton + the user's default browser (+ this app) may be foreground
// while on. Blocked
// apps are never closed — focus is bounced back to Ableton, or the Cook
// Timer overlay is shown when Ableton isn't running. Toggling off via
// button / tray / Ctrl+Shift+F always works instantly (globalShortcut
// fires no matter which app is foreground).
function raiseAbletonWindow(hwnd) {
  const cmd = psFocusWindowCommand(hwnd);
  if (!cmd) return false;
  if (useOneShot) {
    // Fallback helper mode: one short-lived powershell per bounce
    // (throttled by FocusGuard, so this stays rare).
    try {
      execFile('powershell.exe',
        ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', PS_BOOTSTRAP + '\r\n' + cmd],
        { windowsHide: true, timeout: 8000 }, () => { /* best effort */ });
      return true;
    } catch { return false; }
  }
  if (!ps || !psReady) return false;
  try { ps.stdin.write(cmd + '\r\n'); return true; } catch { return false; }
}

function showFocusOverlay() {
  if (!win || win.isDestroyed()) createWindow();
  if (!win) return;
  focusOverlayActive = true;
  // Temporarily pin above the blocked app; restored to the user's
  // pin-on-top setting as soon as an allowed app is foreground again
  // or focus mode turns off (see clearFocusOverlay).
  try { win.setAlwaysOnTop(true, 'screen-saver'); } catch { /* noop */ }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  try { win.moveTop(); } catch { /* noop */ }
}

function clearFocusOverlay() {
  if (!focusOverlayActive) return;
  focusOverlayActive = false;
  if (win && !win.isDestroyed()) {
    try { win.setAlwaysOnTop(!!settings.alwaysOnTop); } catch { /* noop */ }
  }
}

function enforceFocus(sample) {
  if (SIMULATION || !focusGuard.on) return;
  const decision = focusGuard.decide(sample, Date.now());
  if (decision.action === 'bounce-ableton') {
    if (!raiseAbletonWindow(sample.abletonHwnd)) showFocusOverlay();
  } else if (decision.action === 'show-overlay') {
    showFocusOverlay();
  } else if (decision.action === 'none') {
    clearFocusOverlay();
  }
  // 'throttled': a bounce/overlay just happened; wait for the next sample.
}

// Detect the Windows default browser from the registry (UserChoice ProgId
// -> shell\open\command -> exe; see lib/browser.js). One short-lived
// PowerShell read; any failure keeps the common-browsers fallback so the
// user is never locked out of browsing. Called at startup, on every
// focus-mode enable, and periodically while focus is on, so changing the
// default browser in Windows Settings is picked up without a restart.
function detectDefaultBrowser() {
  if (SIMULATION || browserDetectBusy || quitting) return;
  browserDetectBusy = true;
  try {
    execFile('powershell.exe',
      ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', PS_DEFAULT_BROWSER_COMMAND],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        browserDetectBusy = false;
        if (err || !stdout) return; // keep previous/fallback
        const browser = parseBrowserJson(stdout);
        if (!browser) return; // keep previous/fallback
        const before = focusGuard.browserName + '|' + (focusGuard.snapshot().browserExe || '');
        focusGuard.setBrowser(browser);
        const after = focusGuard.browserName + '|' + (focusGuard.snapshot().browserExe || '');
        if (before !== after) {
          updateTrayMenu();
          pushState();
          // If focus is on and the (new) browser state changes what's
          // allowed, re-evaluate the current foreground right away.
          if (focusGuard.on && lastSample) enforceFocus(lastSample);
        }
      });
  } catch {
    browserDetectBusy = false;
  }
}

function setFocusMode(on) {
  focusGuard.setOn(!!on);
  if (focusGuard.on) {
    detectDefaultBrowser(); // fresh read on every enable
    if (!SIMULATION && !browserRefreshTimer) {
      browserRefreshTimer = setInterval(detectDefaultBrowser, 30000);
    }
    // Poll the foreground ~3x/sec while locked in so blocked apps bounce
    // fast; the normal 1s tick keeps tracking/discord/state as before.
    if (!SIMULATION && !focusPollTimer) {
      focusPollTimer = setInterval(pollPowerShell, 350);
    }
    // Act on the current foreground app right away, don't wait a tick.
    if (lastSample) enforceFocus(lastSample);
    else if (!SIMULATION) pollPowerShell();
  } else {
    if (focusPollTimer) { clearInterval(focusPollTimer); focusPollTimer = null; }
    if (browserRefreshTimer) { clearInterval(browserRefreshTimer); browserRefreshTimer = null; }
    clearFocusOverlay();
  }
  updateTrayMenu();
  pushState();
  return fullState();
}

function toggleFocusMode() {
  return setFocusMode(!focusGuard.on);
}

function registerFocusShortcut() {
  try {
    focusShortcutOk = globalShortcut.register(FOCUS_SHORTCUT, () => {
      toggleFocusMode();
    });
  } catch {
    focusShortcutOk = false;
  }
  if (!focusShortcutOk) {
    // Another app owns Ctrl+Shift+F: button + tray toggle still work,
    // and the UI notes the shortcut is unavailable.
    console.warn(`Focus Mode shortcut ${FOCUS_SHORTCUT_LABEL} could not be registered`);
  }
}

// ---------- plugin search overlay (v1.6.0, public) ----------
// Ctrl+Shift+Space shows the overlay ONLY when Ableton is foreground
// (boss rule), and only while the footer "Plugin search" toggle is on.
// Enter copies the plugin name and pastes it into Ableton browser
// search (Ctrl+F, Ctrl+V), then optionally Down+Enter opens the first
// result — Ableton has no external plugin API, so this is the route.
// Lazy require + try/catch: if the lib ever fails to load, the rest of
// the app still runs and the toggle simply does nothing.
let pluginWin = null;
let pluginLib = null;
let pluginShortcutOk = false;
let showPluginOverlay = null;
function applyPluginSearchShortcut() {
  if (!pluginLib || !showPluginOverlay) return false;
  try { globalShortcut.unregister(pluginLib.PLUGIN_SHORTCUT); } catch { /* noop */ }
  pluginShortcutOk = false;
  if (settings.pluginSearch === false) return false;
  try {
    pluginShortcutOk = globalShortcut.register(pluginLib.PLUGIN_SHORTCUT, showPluginOverlay);
  } catch { pluginShortcutOk = false; }
  if (!pluginShortcutOk) {
    console.warn(`Plugin search shortcut ${pluginLib.PLUGIN_SHORTCUT_LABEL} unavailable`);
  }
  return pluginShortcutOk;
}
function setupPluginSearch() {
  try { pluginLib = require('./lib/plugin-search'); } catch { return; }
  const { clipboard } = require('electron');
  let cache = null;
  const listPlugins = () => {
    if (!cache) {
      const scanned = IS_WIN ? pluginLib.scanPlugins() : [];
      cache = pluginLib.mergePlugins(scanned, pluginLib.STOCK_DEVICES);
    }
    return {
      plugins: cache,
      favourites: settings.pluginFavourites || [],
      autoOpen: settings.pluginAutoOpen !== false,
    };
  };
  ipcMain.handle('plugin-search-list', () => listPlugins());
  ipcMain.handle('plugin-search-favourite', (_e, name) => {
    settings.pluginFavourites = pluginLib.toggleFavourite(settings.pluginFavourites || [], String(name));
    saveData();
    return settings.pluginFavourites;
  });
  ipcMain.handle('plugin-search-close', () => { if (pluginWin) pluginWin.hide(); });
  ipcMain.handle('plugin-search-set-auto-open', (_e, on) => {
    settings.pluginAutoOpen = !!on;
    saveData();
    return settings.pluginAutoOpen;
  });
  ipcMain.handle('plugin-search-choose', (_e, name, autoOpen) => {
    // Paste the spaced human name (DUNE 3, not DUNE3): Ableton search
    // does not match glued VST filenames. Idempotent.
    name = pluginLib.displayName(String(name));
    clipboard.writeText(name);
    if (pluginWin) pluginWin.hide();
    // Experimental paste into Ableton browser search; auto-open then
    // Down+Enter loads the first result (toggle in the overlay).
    const cmd = IS_WIN && lastSample
      ? pluginLib.psPasteIntoAbletonCommand(lastSample.abletonHwnd, {
        autoOpen: typeof autoOpen === 'boolean'
          ? autoOpen : settings.pluginAutoOpen !== false,
      }) : null;
    if (cmd) {
      if (useOneShot || !ps || !psReady) {
        try {
          execFile('powershell.exe',
            ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', PS_BOOTSTRAP + '\r\n' + cmd],
            { windowsHide: true, timeout: 8000 }, () => { /* best effort */ });
        } catch { /* clipboard copy already done */ }
      } else {
        try { ps.stdin.write(cmd + '\r\n'); } catch { /* clipboard copy already done */ }
      }
    }
    return { copied: name, pasteAttempted: !!cmd, autoOpen: typeof autoOpen === 'boolean' ? autoOpen : settings.pluginAutoOpen !== false };
  });
  showPluginOverlay = (manual = false) => {
    if (settings.pluginSearch === false) return false; // footer toggle off
    // Shortcut: Ableton foreground only. Topbar Plugins pill click
    // (manual): always open — paste brings Ableton forward, or the
    // name is copied if Ableton is closed.
    if (!pluginLib.shouldShowOverlay(lastSample, SIMULATION, manual === true)) return false;
    if (!pluginWin || pluginWin.isDestroyed()) {
      pluginWin = new BrowserWindow({
        width: 640, height: 560, frame: false, transparent: true,
        alwaysOnTop: true, skipTaskbar: true, resizable: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload-plugin.js'),
          contextIsolation: true, nodeIntegration: false, sandbox: true,
        },
      });
      pluginWin.loadFile(path.join(__dirname, 'src', 'plugin-overlay.html'));
      pluginWin.on('blur', () => { if (pluginWin) pluginWin.hide(); });
    }
    pluginWin.center();
    pluginWin.show();
    pluginWin.focus();
    pluginWin.webContents.send('plugin-search-show');
    return true;
  };
  ipcMain.handle('plugin-search-open', () => showPluginOverlay(true));
  applyPluginSearchShortcut();
}

// ---------- tick ----------
let tickCount = 0;
function afterTick() {
  tickCount += 1;
  pushState();
  if (discord) {
    discord.update(buildActivity(
      tracker.snapshot(), Date.now(), settings.discordAssetKey, builtInLogoUrl));
  }
  if (tickCount % 5 === 0) scheduleSave();
}
function tick() {
  if (SIMULATION) {
    tracker.update({ abletonOpen: sim.abletonOpen, focused: sim.focused }, Date.now());
    afterTick();
  } else {
    pollPowerShell();
    if (!psReady && !useOneShot) {
      tracker.pauseUnknown(Date.now());
    } else {
      // Even between poll answers, keep the displayed clock moving 1x/sec
      // by re-accruing with the last known sample.
      tracker.update(
        { abletonOpen: tracker.abletonOpen, focused: tracker.focused },
        Date.now(),
      );
    }
    afterTick();
  }
}

// ---------- window / tray ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 680,
    minWidth: 860,
    minHeight: 540,
    title: 'Cook with Ableton',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#0b0b0c',
    autoHideMenuBar: true,
    // No native header in any build — built-in controls live in the
    // topbar (drag region + min/max/close). Close still respects
    // hide-to-tray via the 'close' handler below.
    frame: false,
    alwaysOnTop: !!settings.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  // Key & BPM mic recording: allow microphone only, deny everything else.
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  } catch (e) { /* older Electron */ }
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.on('close', (event) => {
    if (!quitting && settings.hideToTray && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('maximize', () => pushState());
  win.on('unmaximize', () => pushState());
  win.on('closed', () => { win = null; });
  return win;
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
    tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 }));
  } catch {
    tray = null;
    return;
  }
  tray.setToolTip('Cook with Ableton');
  updateTrayMenu();
  tray.on('click', () => { if (win) { win.show(); win.focus(); } else createWindow(); });
}

// Rebuilt whenever Focus Mode toggles so the checkbox stays truthful.
function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Show Cook with Ableton', click: () => { if (win) { win.show(); win.focus(); } else createWindow(); } },
    {
      label: `Focus mode — only Ableton + ${focusGuard.browserName} (${FOCUS_SHORTCUT_LABEL})`,
      type: 'checkbox',
      checked: focusGuard.on,
      click: () => toggleFocusMode(),
    },
    // No update entry in Store builds — the Store updates the app itself.
    ...(IS_STORE_BUILD ? [] : [{
      label: 'Check for updates',
      click: () => {
        if (win) { win.show(); win.focus(); } else createWindow();
        checkForUpdates(true);
      },
    }]),
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('get-state', () => fullState());
  ipcMain.handle('set-mode', (_e, mode) => {
    tracker.setMode(mode, Date.now());
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('reset-session', () => {
    tracker.resetSession(Date.now());
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('reset-all', () => {
    tracker.resetAll(Date.now());
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('set-setting', (_e, key, value) => {
    if (!(key in settings)) return fullState();
    settings[key] = key === 'discordAssetKey'
      ? sanitizeAssetKey(value)
      : key === 'discordClientId'
        ? String(value || '').trim()
        : value;
    if (key === 'discordAssetKey') {
      // Saving from Advanced is an explicit choice (even "ableton");
      // clearing it returns to the built-in logo.
      settings.discordAssetKeyExplicit = !!settings.discordAssetKey;
    }
    if (key === 'discordClientId' && discord) {
      // Empty custom ID (incl. "Reset to default") -> embedded shared app.
      discord.setClientId(resolveDiscordClientId(settings.discordClientId));
    }
    if (key === 'pluginSearch') { settings.pluginSearch = !!value; applyPluginSearchShortcut(); }
    if (key === 'alwaysOnTop' && win && !focusOverlayActive) win.setAlwaysOnTop(!!value);
    if (key === 'startOnLogin' && IS_WIN) {
      try { app.setLoginItemSettings({ openAtLogin: !!value }); } catch { /* noop */ }
    }
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('set-intention', (_e, text) => {
    tracker.setIntention(text, Date.now());
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('set-outcome', (_e, id, outcome) => {
    tracker.setOutcome(id, outcome);
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('dismiss-pending-outcome', () => {
    tracker.dismissPendingOutcome();
    saveData(); pushState();
    return fullState();
  });
  ipcMain.handle('toggle-focus', () => toggleFocusMode());
  ipcMain.handle('window-control', (_e, action) => {
    if (!win || win.isDestroyed()) return false;
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize(); else win.maximize();
    } else if (action === 'close') win.close();
    else return false;
    return true;
  });
  ipcMain.handle('set-focus', (_e, on) => setFocusMode(!!on));
  ipcMain.handle('get-update-state', () => updateState);
  ipcMain.handle('check-updates', () => checkForUpdates(true));
  ipcMain.handle('download-update', () => downloadUpdate());
  ipcMain.handle('install-update', () => installUpdate());
  ipcMain.handle('dismiss-update', () => setUpdateState({ type: 'dismissed' }));
  ipcMain.handle('open-discord-dev', () => {
    shell.openExternal('https://discord.com/developers/applications');
    return true;
  });
  ipcMain.handle('sim-set', (_e, patch) => {
    if (SIMULATION && patch && typeof patch === 'object') {
      if ('abletonOpen' in patch) sim.abletonOpen = !!patch.abletonOpen;
      if ('focused' in patch) sim.focused = !!patch.focused;
      if (!sim.abletonOpen) sim.focused = false;
      tick();
    }
    return fullState();
  });
}

// ---------- app lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { win.show(); win.focus(); }
  });

  app.whenReady().then(() => {
    let savedTracker = loadData();
    if (SIMULATION && process.env.SIM_SEED === '1') {
      // Dev/screenshot only (never on Windows): believable past week so the
      // graph stats can be visually checked.
      const { dateKey } = require('./lib/tracker');
      const H = 3600000;
      const history = {};
      const amounts = [1.2, 0, 2.6, 3.4, 0.8, 4.1, 1.75]; // last 7 days, today last
      amounts.forEach((h, i) => {
        const d = new Date(); d.setDate(d.getDate() - (amounts.length - 1 - i));
        if (h > 0) history[dateKey(d)] = Math.round(h * H);
      });
      const hourly = {};
      const today = new Array(24).fill(0);
      [[10, 0.4], [11, 0.6], [14, 0.35], [15, 0.4]].forEach(([hr, h]) => { today[hr] = h * H; });
      hourly[dateKey(new Date())] = today;
      savedTracker = {
        mode: 'focused',
        sessionMs: 42 * 60000 + 18000,
        todayMs: Math.round(1.75 * H),
        weekMs: Math.round(amounts.reduce((a, b) => a + b, 0) * H),
        allTimeMs: Math.round(63.4 * H),
        todayDate: dateKey(new Date()),
        history,
        hourly,
        sessions: [
          { id: 'seed1', date: dateKey(new Date()), intention: 'finish chorus drums', outcome: 'kept', startedAt: Date.now() - 3 * H, endedAt: Date.now() - 2.4 * H, ms: Math.round(0.6 * H) },
          { id: 'seed2', date: dateKey(new Date()), intention: 'try a new bass sound', outcome: 'revisit', startedAt: Date.now() - 2 * H, endedAt: Date.now() - 1.6 * H, ms: Math.round(0.4 * H) },
        ],
        draftIntention: '',
        currentSession: { id: 'seed3', date: dateKey(new Date()), intention: 'arrange the drop', outcome: null, startedAt: Date.now() - 42 * 60000, endedAt: null, ms: 42 * 60000 + 18000 },
      };
      sim.abletonOpen = true; sim.focused = true;
    }
    tracker = new Tracker(savedTracker);
    discord = new DiscordPresence({ onStatus: () => pushState() });
    // Automatic out of the box: custom ID if one was saved, otherwise the
    // embedded shared application. Existing installs with a saved empty
    // ID migrate to the embedded default here.
    discord.setClientId(resolveDiscordClientId(settings.discordClientId));
    // Refresh the built-in logo URL in the background (presence already
    // works with the hardcoded fallback; if Discord's current app icon
    // differs, the next presence update picks the new URL up).
    resolveBuiltInLogoUrl()
      .then((url) => {
        if (url && url !== builtInLogoUrl) {
          builtInLogoUrl = url;
          if (tracker) afterTick();
        }
      })
      .catch(() => { /* fallback URL already in use */ });
    if (IS_WIN) {
      try { app.setLoginItemSettings({ openAtLogin: !!settings.startOnLogin }); } catch { /* noop */ }
    }
    registerIpc();
    detectDefaultBrowser(); // so tooltip/banner name the right browser
    createWindow();
    createTray();
    registerFocusShortcut();
    setupPluginSearch();
    setupAutoUpdater();
    // Quiet update check shortly after launch — delayed and non-blocking,
    // silent if offline or already up to date. Skipped in Store builds.
    if (!IS_STORE_BUILD) {
      setTimeout(() => { checkForUpdates(false).catch(() => { /* silent */ }); }, 8000);
    }
    if (!SIMULATION) startPowerShell();
    setInterval(tick, 1000);
    tick();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else if (win) win.show();
    });
  });

  app.on('window-all-closed', () => {
    // Keep tracking from the tray; only quit via tray menu / OS shutdown.
    if (!tray && process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    if (focusPollTimer) { clearInterval(focusPollTimer); focusPollTimer = null; }
    if (browserRefreshTimer) { clearInterval(browserRefreshTimer); browserRefreshTimer = null; }
    try { globalShortcut.unregisterAll(); } catch { /* noop */ }
    if (tracker) saveData();
    if (discord) discord.destroy();
    if (ps) { try { ps.kill(); } catch { /* noop */ } }
  });
}
