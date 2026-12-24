'use strict';
const assert = require('assert');
const {
  classifyForeground, isAllowedForeground, FocusGuard,
  psFocusWindowCommand, FOCUS_SHORTCUT, FOCUS_SHORTCUT_LABEL,
  BOUNCE_MIN_INTERVAL_MS, MAX_ABLETON_BOUNCES,
} = require('../lib/focus');
const {
  parseOpenCommand, resolveDefaultBrowser, fallbackBrowser,
  allowedExeNames, browserDisplayName, parseBrowserJson,
  PS_DEFAULT_BROWSER_COMMAND, BROWSER_MARKER,
} = require('../lib/browser');

// Sample registry values (UserChoice ProgId + HKCR shell\open\command).
const REG = {
  chrome: {
    progId: 'ChromeHTML',
    openCommand: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" -- "%1"',
  },
  edge: {
    progId: 'MSEdgeHTM',
    openCommand: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1',
  },
  brave: {
    progId: 'BraveHTML',
    openCommand: '"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" -- "%1"',
  },
  firefox: {
    progId: 'FirefoxHTML-308046B0AF4A39CB',
    openCommand: '"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"',
  },
  opera: {
    progId: 'OperaStable',
    openCommand: '"C:\\Users\\USER\\AppData\\Local\\Programs\\Opera\\launcher.exe" -- "%1"',
  },
  arc: {
    progId: 'ArcHTML',
    openCommand: '"C:\\Users\\USER\\AppData\\Local\\Arc\\Arc.exe" -- "%1"',
  },
  unknown: {
    progId: 'VivaldiHTM',
    openCommand: '"C:\\Users\\USER\\AppData\\Local\\Vivaldi\\Application\\vivaldi.exe" -- "%1"',
  },
  custom: {
    progId: 'MyBrowserHTML',
    openCommand: 'C:\\Program Files\\My Browser\\mybrowser.exe "%1"',
  },
};
const brave = resolveDefaultBrowser(REG.brave);

let checks = 0;
function eq(actual, expected, label) {
  assert.deepStrictEqual(actual, expected, label);
  checks += 1;
}

// --- default-browser detection: ProgId -> exe (sample registry values) ---
eq(resolveDefaultBrowser(REG.chrome).exeName, 'chrome', 'ChromeHTML -> chrome.exe');
eq(resolveDefaultBrowser(REG.chrome).displayName, 'Chrome', 'Chrome display name');
eq(resolveDefaultBrowser(REG.edge).exeName, 'msedge', 'MSEdgeHTM -> msedge.exe');
eq(resolveDefaultBrowser(REG.edge).displayName, 'Edge', 'Edge display name');
eq(brave.exeName, 'brave', 'BraveHTML -> brave.exe');
eq(brave.displayName, 'Brave', 'Brave display name');
eq(brave.fallback, false, 'detected browser is not fallback');
eq(resolveDefaultBrowser(REG.firefox).exeName, 'firefox', 'FirefoxHTML-<hash> -> firefox.exe');
eq(resolveDefaultBrowser(REG.firefox).displayName, 'Firefox', 'Firefox display name');
eq(resolveDefaultBrowser(REG.opera).exeName, 'opera', 'Opera launcher.exe -> opera process');
eq(resolveDefaultBrowser(REG.opera).displayName, 'Opera', 'Opera display name');
eq(resolveDefaultBrowser(REG.arc).exeName, 'arc', 'ArcHTML -> Arc.exe (case-insensitive)');
eq(resolveDefaultBrowser(REG.unknown).displayName, 'Vivaldi', 'known exe gets friendly name');
eq(resolveDefaultBrowser(REG.custom).exeName, 'mybrowser', 'unquoted path with spaces parses');
eq(resolveDefaultBrowser(REG.custom).displayName, 'MyBrowser', 'unknown browser prettified from ProgId');
eq(parseOpenCommand('"%ProgramFiles%\\Mozilla Firefox\\firefox.exe" -osint').exeName,
  'firefox', 'env-var path parses');
eq(parseOpenCommand(''), null, 'empty command rejected');
eq(parseOpenCommand(null), null, 'null command rejected');
eq(parseOpenCommand('"C:\\nope\\readme.txt"'), null, 'non-exe command rejected');
eq(resolveDefaultBrowser(null), null, 'null registry input rejected');
eq(resolveDefaultBrowser({ progId: 'ChromeHTML' }), null, 'missing command rejected');
eq(resolveDefaultBrowser({ progId: 'X', openCommand: '"C:\\Windows\\System32\\rundll32.exe" shell32.dll' }),
  null, 'shell-trick handler rejected (fallback instead)');
eq(parseBrowserJson(BROWSER_MARKER + JSON.stringify(
  { progId: REG.brave.progId, command: REG.brave.openCommand })).exeName,
  'brave', 'helper JSON line parses');
eq(parseBrowserJson(BROWSER_MARKER + '{"progId":null,"command":null}'), null,
  'empty registry result = detection failure');
eq(parseBrowserJson('garbage'), null, 'garbage helper output rejected');
eq(PS_DEFAULT_BROWSER_COMMAND.includes('UrlAssociations'), true, 'PS reads UserChoice');
eq(PS_DEFAULT_BROWSER_COMMAND.includes('shell\\open\\command'), true, 'PS reads open command');

// --- fallback: detection failure allows common browsers, never locks out ---
const fb = fallbackBrowser();
eq(fb.fallback, true, 'fallback flagged');
eq(browserDisplayName(fb), 'your browser', 'fallback wording');
eq(browserDisplayName(brave), 'Brave', 'detected wording');
eq(browserDisplayName(null), 'your browser', 'null wording');
for (const exe of ['chrome', 'msedge', 'brave', 'firefox', 'opera', 'arc', 'vivaldi']) {
  eq(allowedExeNames(fb).includes(exe), true, `fallback allows ${exe}`);
  eq(classifyForeground(exe, fb), 'browser', `fallback: ${exe} allowed`);
  eq(classifyForeground(exe), 'browser', `no browser arg: ${exe} allowed (fallback)`);
}
eq(allowedExeNames(brave), ['brave'], 'detected browser allows only its exe');
eq(allowedExeNames(null).includes('firefox'), true, 'null browser = fallback list');

// --- allowed-app classification (detected default = Brave) ---
eq(classifyForeground('Ableton Live 12 Suite', brave), 'ableton', 'Ableton Suite allowed');
eq(classifyForeground('Ableton Live 11 Standard.exe', brave), 'ableton', 'Ableton .exe allowed');
eq(classifyForeground('Ableton Live 10 Lite', brave), 'ableton', 'Ableton Lite allowed');
eq(classifyForeground('brave', brave), 'browser', 'default browser allowed');
eq(classifyForeground('Brave.exe', brave), 'browser', 'default browser .exe allowed');
eq(classifyForeground('chrome', brave), 'blocked', 'other browsers blocked when Brave is default');
eq(classifyForeground('msedge', brave), 'blocked', 'Edge blocked when Brave is default');
eq(classifyForeground('firefox', brave), 'blocked', 'Firefox blocked when Brave is default');
eq(classifyForeground('Ableton Cook Timer', brave), 'self', 'Cook Timer itself allowed');
eq(classifyForeground('Ableton Cook Timer.exe', brave), 'self', 'Cook Timer.exe allowed');
eq(classifyForeground('Discord', brave), 'blocked', 'Discord blocked');
eq(classifyForeground('explorer', brave), 'blocked', 'Explorer blocked');
eq(classifyForeground('Spotify', brave), 'blocked', 'Spotify blocked');
eq(classifyForeground('AbletonPush', brave), 'blocked', 'AbletonPush is not Ableton Live');
eq(classifyForeground('chromium', brave), 'blocked', 'lookalikes blocked');
eq(classifyForeground('', brave), 'none', 'empty foreground = none');
eq(classifyForeground(null, brave), 'none', 'null foreground = none');
eq(classifyForeground('consent', brave), 'system', 'UAC prompt never bounced');
eq(classifyForeground('LockApp', brave), 'system', 'lock screen never bounced');
eq(isAllowedForeground('brave', brave), true, 'default browser allowed helper');
eq(isAllowedForeground('chrome', brave), false, 'non-default browser not allowed helper');
eq(isAllowedForeground('Discord', brave), false, 'discord not allowed helper');
eq(FOCUS_SHORTCUT, 'CommandOrControl+Shift+F', 'accelerator');
eq(FOCUS_SHORTCUT_LABEL, 'Ctrl+Shift+F', 'shortcut label');

// --- starts OFF, toggle state machine ---
const g = new FocusGuard();
eq(g.on, false, 'focus starts OFF on launch (never persisted)');
eq(g.decide({ foreground: 'Discord', abletonOpen: true, abletonHwnd: 123 }, 1000).action,
  'none', 'no enforcement while off');
eq(g.toggle().on, true, 'toggle on');
eq(g.toggle().on, false, 'toggle off');
eq(g.setOn(true).on, true, 'setOn(true)');
eq(g.setOn(false).blockedApp, null, 'turning off clears blocked state');

// --- bounce to Ableton when it's running, throttled ---
g.setOn(true);
g.setBrowser(brave);
eq(g.snapshot().browserName, 'Brave', 'snapshot names detected browser');
eq(g.snapshot().browserExe, 'brave', 'snapshot carries browser exe');
const inDiscord = { foreground: 'Discord', abletonOpen: true, abletonHwnd: 4242 };
eq(g.decide(inDiscord, 10000).action, 'bounce-ableton', 'blocked app bounces to Ableton');
eq(g.blockedApp, 'Discord', 'blocked app recorded');
eq(g.decide(inDiscord, 10000 + BOUNCE_MIN_INTERVAL_MS - 1).action, 'throttled',
  'immediate repeat is throttled (no flicker loop)');
eq(g.decide(inDiscord, 10000 + BOUNCE_MIN_INTERVAL_MS).action, 'bounce-ableton',
  'bounce again after throttle window');

// --- allowed app clears state ---
eq(g.decide({ foreground: 'brave', abletonOpen: true, abletonHwnd: 4242 }, 20000).action,
  'none', 'default browser allowed while focus on');
eq(g.blockedApp, null, 'blocked state cleared in browser');
eq(g.decide({ foreground: 'chrome', abletonOpen: true, abletonHwnd: 4242 }, 20500).action,
  'bounce-ableton', 'non-default browser bounces like any blocked app');
eq(g.decide({ foreground: 'Ableton Live 12 Suite', abletonOpen: true, abletonHwnd: 4242 }, 21000).action,
  'none', 'Ableton allowed');
eq(g.decide({ foreground: 'Ableton Cook Timer', abletonOpen: false }, 22000).action,
  'none', 'Cook Timer itself allowed (button always reachable)');

// --- Ableton closed: overlay, and escape hatch still works ---
const g2 = new FocusGuard();
g2.setOn(true);
const bothClosed = { foreground: 'Discord', abletonOpen: false, abletonHwnd: 0 };
eq(g2.decide(bothClosed, 50000).action, 'show-overlay',
  'Ableton+browser closed + blocked app = overlay');
eq(g2.decide(bothClosed, 50100).action, 'throttled', 'overlay re-show throttled');
eq(g2.decide(bothClosed, 50000 + BOUNCE_MIN_INTERVAL_MS).action, 'show-overlay',
  'overlay returns if user clicks back into blocked app');
// Escape hatch: shortcut/tray/button toggle must work in exactly this state.
eq(g2.toggle().on, false, 'toggle OFF works with Ableton+browser closed');
eq(g2.decide(bothClosed, 60000).action, 'none', 'no enforcement after escape');

// --- Ableton open but no window handle: overlay fallback ---
const g3 = new FocusGuard();
g3.setOn(true);
eq(g3.decide({ foreground: 'Spotify', abletonOpen: true, abletonHwnd: 0 }, 1000).action,
  'show-overlay', 'no Ableton hwnd = overlay fallback');

// --- repeated failed bounces fall back to overlay ---
const g4 = new FocusGuard();
g4.setBrowser(brave);
g4.setOn(true);
let t = 0;
for (let i = 0; i < MAX_ABLETON_BOUNCES; i++) {
  t += BOUNCE_MIN_INTERVAL_MS;
  eq(g4.decide(inDiscord, t).action, 'bounce-ableton', `bounce attempt ${i + 1}`);
}
t += BOUNCE_MIN_INTERVAL_MS;
eq(g4.decide(inDiscord, t).action, 'show-overlay',
  'after max failed bounces, overlay instead of fighting foreground lock');
// A different blocked app gets a fresh bounce budget.
t += BOUNCE_MIN_INTERVAL_MS;
eq(g4.decide({ foreground: 'Spotify', abletonOpen: true, abletonHwnd: 4242 }, t).action,
  'bounce-ableton', 'new blocked app resets bounce budget');
// Returning to an allowed app resets everything.
t += BOUNCE_MIN_INTERVAL_MS;
eq(g4.decide({ foreground: 'brave', abletonOpen: true, abletonHwnd: 4242 }, t).action,
  'none', 'back to default browser');
t += BOUNCE_MIN_INTERVAL_MS;
eq(g4.decide(inDiscord, t).action, 'bounce-ableton', 'fresh budget after allowed app');

// --- system surfaces / empty foreground never intervene ---
const g5 = new FocusGuard();
g5.setOn(true);
eq(g5.decide({ foreground: 'consent', abletonOpen: true, abletonHwnd: 1 }, 1000).action,
  'none', 'UAC prompt not bounced');
eq(g5.decide({ foreground: '', abletonOpen: false }, 2000).action,
  'none', 'empty foreground not bounced');

// --- browser re-detection while focus is on ---
const g6 = new FocusGuard();
eq(g6.snapshot().browserName, 'your browser', 'starts on fallback wording');
eq(g6.snapshot().browserFallback, true, 'starts fallback');
g6.setOn(true);
eq(g6.decide({ foreground: 'firefox', abletonOpen: true, abletonHwnd: 9 }, 1000).action,
  'none', 'fallback allows Firefox before detection');
g6.setBrowser(resolveDefaultBrowser(REG.firefox));
eq(g6.snapshot().browserName, 'Firefox', 'detection updates wording');
eq(g6.decide({ foreground: 'brave', abletonOpen: true, abletonHwnd: 9 }, 2000).action,
  'bounce-ableton', 'after detection only the default browser is allowed');
g6.setBrowser(null);
eq(g6.snapshot().browserFallback, true, 'failed re-detect returns to fallback');
eq(g6.decide({ foreground: 'brave', abletonOpen: true, abletonHwnd: 9 }, 3000).action,
  'none', 'fallback again allows common browsers');

// --- PowerShell focus command: integer-only interpolation ---
const cmd = psFocusWindowCommand(4242);
eq(typeof cmd, 'string', 'focus command built');
eq(cmd.includes('[IntPtr]4242'), true, 'hwnd embedded');
eq(cmd.includes('SetForegroundWindow'), true, 'raises window');
eq(psFocusWindowCommand('4242; evil'), null, 'string injection rejected');
eq(psFocusWindowCommand(0), null, 'zero hwnd rejected');
eq(psFocusWindowCommand(-5), null, 'negative hwnd rejected');
eq(psFocusWindowCommand(1.5), null, 'fractional hwnd rejected');
eq(psFocusWindowCommand(null), null, 'null hwnd rejected');

console.log(`focus: ${checks} checks passed`);
