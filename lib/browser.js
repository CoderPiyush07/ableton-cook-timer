'use strict';
/**
 * Default-browser detection for Focus Mode (pure parsing, testable).
 *
 * Windows records the user's default https handler at
 *   HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice
 *     ProgId = e.g. "ChromeHTML", "MSEdgeHTM", "BraveHTML", "FirefoxHTML-…"
 * and the command that ProgId launches at
 *   HKCR\<ProgId>\shell\open\command  (default value)
 *     e.g. "\"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\" -- \"%1\""
 * main.js runs the PowerShell below to read those two values; everything
 * here just turns them into { exeName, displayName } generically — any
 * browser works, known ones just get a nicer display name. If detection
 * fails for any reason we fall back to allowing the common browsers, so
 * the user is never locked out of browsing altogether.
 */

// exe base name (lowercase, no .exe) -> friendly display name.
// Only affects wording; enforcement works for any exe name.
const KNOWN_BROWSERS = {
  chrome: 'Chrome',
  msedge: 'Edge',
  brave: 'Brave',
  firefox: 'Firefox',
  opera: 'Opera',
  arc: 'Arc',
  vivaldi: 'Vivaldi',
  waterfox: 'Waterfox',
  librewolf: 'LibreWolf',
  floorp: 'Floorp',
  zen: 'Zen',
  thorium: 'Thorium',
  yandex: 'Yandex',
  whale: 'Whale',
  duckduckgo: 'DuckDuckGo',
  mullvadbrowser: 'Mullvad Browser',
  torbrowser: 'Tor Browser',
  iexplore: 'Internet Explorer',
  safari: 'Safari',
  chromium: 'Chromium',
  centbrowser: 'Cent Browser',
  slimjet: 'Slimjet',
  maxthon: 'Maxthon',
  qutebrowser: 'qutebrowser',
  nyxt: 'Nyxt',
};

// Allowed only when default-browser detection fails (never lock the user
// out of every browser because a registry read hiccuped).
const FALLBACK_BROWSER_EXES = Object.keys(KNOWN_BROWSERS);

const BROWSER_MARKER = '@@BROWSER@@';

function cleanExeName(name) {
  if (typeof name !== 'string') return '';
  return name.trim().replace(/\.exe$/i, '').toLowerCase();
}

/**
 * Extract the executable from a shell\open\command string.
 * Handles quoted paths, unquoted paths with spaces, env vars, and
 * trailing args. Returns { exePath, exeName } or null.
 */
function parseOpenCommand(command) {
  if (typeof command !== 'string') return null;
  const cmd = command.trim();
  if (!cmd) return null;
  let exePath = '';
  if (cmd.startsWith('"')) {
    const end = cmd.indexOf('"', 1);
    if (end <= 1) return null;
    exePath = cmd.slice(1, end);
  } else {
    // Unquoted: the exe path runs up to the first ".exe" (paths may
    // contain spaces, e.g. C:\Program Files\...\firefox.exe -osint).
    const m = cmd.match(/^(.*?\.exe)(?=\s|$)/i);
    if (!m) return null;
    exePath = m[1];
  }
  exePath = exePath.trim();
  if (!/\.exe$/i.test(exePath)) return null;
  const base = exePath.split(/[\\/]/).pop() || '';
  const exeName = cleanExeName(base);
  if (!exeName) return null;
  return { exePath, exeName };
}

// Some browsers register a launcher exe whose process name differs from
// the actual browser window process (Opera: launcher.exe -> opera.exe).
function normalizeExeName(exeName, exePath, progId) {
  const hay = `${exePath || ''} ${progId || ''}`.toLowerCase();
  if (exeName === 'launcher' && hay.includes('opera')) return 'opera';
  return exeName;
}

function displayNameFor(exeName, progId) {
  if (KNOWN_BROWSERS[exeName]) return KNOWN_BROWSERS[exeName];
  // Unknown browser: prettify the ProgId (strip HTML/HTM suffixes and
  // install-hash tails like FirefoxHTML-308046B0AF4A39CB), else the exe.
  if (typeof progId === 'string' && progId.trim()) {
    const pretty = progId.trim()
      .replace(/[-_][0-9A-Fa-f]{8,}.*$/, '')
      .replace(/(HTML|HTM|URL|Browser)$/i, '')
      .trim();
    if (pretty && /^[A-Za-z][A-Za-z0-9 ._-]*$/.test(pretty)) return pretty;
  }
  return exeName ? exeName.charAt(0).toUpperCase() + exeName.slice(1) : 'your browser';
}

/**
 * Resolve { progId, openCommand } (as read from the registry) into
 * { exeName, exeFile, exePath, displayName, progId, fallback:false },
 * or null if either value is missing/unparseable.
 */
function resolveDefaultBrowser(input) {
  if (!input || typeof input !== 'object') return null;
  const parsed = parseOpenCommand(input.openCommand);
  if (!parsed) return null;
  const exeName = normalizeExeName(parsed.exeName, parsed.exePath, input.progId);
  // A default handler pointing at something that clearly isn't a browser
  // window process (e.g. rundll32 / explorer shell tricks) would either
  // block browsing or allow everything — treat as detection failure.
  if (['rundll32', 'explorer', 'cmd', 'powershell', 'wscript', 'cscript', 'mshta'].includes(exeName)) {
    return null;
  }
  return {
    exeName,
    exeFile: `${exeName}.exe`,
    exePath: parsed.exePath,
    displayName: displayNameFor(exeName, input.progId),
    progId: typeof input.progId === 'string' ? input.progId : '',
    fallback: false,
  };
}

/** Fallback used until/unless detection succeeds. */
function fallbackBrowser() {
  return {
    exeName: '',
    exeNames: [...FALLBACK_BROWSER_EXES],
    displayName: 'your browser',
    progId: '',
    fallback: true,
  };
}

/** Exe base names (lowercase, no .exe) a browser descriptor allows. */
function allowedExeNames(browser) {
  if (!browser) return [...FALLBACK_BROWSER_EXES];
  if (typeof browser === 'string') {
    const n = cleanExeName(browser);
    return n ? [n] : [...FALLBACK_BROWSER_EXES];
  }
  if (Array.isArray(browser)) {
    const names = browser.map(cleanExeName).filter(Boolean);
    return names.length ? names : [...FALLBACK_BROWSER_EXES];
  }
  if (browser.fallback || !browser.exeName) {
    const names = Array.isArray(browser.exeNames)
      ? browser.exeNames.map(cleanExeName).filter(Boolean)
      : [];
    return names.length ? names : [...FALLBACK_BROWSER_EXES];
  }
  return [cleanExeName(browser.exeName)];
}

function browserDisplayName(browser) {
  if (browser && typeof browser === 'object' && !browser.fallback
    && typeof browser.displayName === 'string' && browser.displayName.trim()) {
    return browser.displayName.trim();
  }
  return 'your browser';
}

/** Parse the PowerShell helper's @@BROWSER@@{...} line. */
function parseBrowserJson(text) {
  if (typeof text !== 'string') return null;
  const idx = text.indexOf(BROWSER_MARKER);
  const body = (idx >= 0 ? text.slice(idx + BROWSER_MARKER.length) : text).trim();
  let obj;
  try { obj = JSON.parse(body); } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  return resolveDefaultBrowser({ progId: obj.progId, openCommand: obj.command });
}

/**
 * PowerShell that reads the default https handler from the registry and
 * prints one @@BROWSER@@ JSON line. https first, http as a fallback;
 * HKCR\<ProgId>\shell\open\command for the launch command. Read-only.
 */
const PS_DEFAULT_BROWSER_COMMAND = [
  '$progId = $null; $command = $null',
  'foreach ($scheme in @("https", "http")) {',
  '  try {',
  '    $uc = "HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\$scheme\\UserChoice"',
  '    $p = (Get-ItemProperty -Path $uc -Name ProgId -ErrorAction Stop).ProgId',
  '    if ($p) {',
  '      $c = (Get-ItemProperty -Path "Registry::HKEY_CLASSES_ROOT\\$p\\shell\\open\\command" -ErrorAction Stop)."(default)"',
  '      if ($c) { $progId = $p; $command = $c; break }',
  '    }',
  '  } catch {}',
  '}',
  '$json = [pscustomobject]@{ progId = $progId; command = $command } | ConvertTo-Json -Compress',
  `Write-Output ("${BROWSER_MARKER}" + $json)`,
].join('; ');

module.exports = {
  KNOWN_BROWSERS,
  FALLBACK_BROWSER_EXES,
  BROWSER_MARKER,
  cleanExeName,
  parseOpenCommand,
  displayNameFor,
  resolveDefaultBrowser,
  fallbackBrowser,
  allowedExeNames,
  browserDisplayName,
  parseBrowserJson,
  PS_DEFAULT_BROWSER_COMMAND,
};
