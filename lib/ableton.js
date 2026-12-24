'use strict';
/** Ableton Live process detection helpers (pure, testable). */

// Matches real Ableton Live process names, e.g.:
// "Ableton Live 12 Suite", "Ableton Live 11 Standard", "Ableton Live 12 Intro",
// "Ableton Live 10 Lite", "Ableton Live 12" (beta), with or without ".exe".
// Does NOT match "AbletonPush", "Live", browsers with Ableton in a tab title, etc.
const ABLETON_PROCESS_RE = /^Ableton Live\b/i;

function isAbletonProcessName(name) {
  if (typeof name !== 'string') return false;
  const clean = name.trim().replace(/\.exe$/i, '');
  return ABLETON_PROCESS_RE.test(clean);
}

/**
 * Parse one poll result from the PowerShell helper.
 * Expected JSON: {"fg":"<foreground process name>","ableton":["<name>",...],
 *                 "abletonHwnd":12345}
 * Returns {abletonOpen, focused, foreground, abletonHwnd}
 * or null if unparseable. abletonHwnd feeds Focus Mode; older helper
 * output without it still parses (abletonHwnd=0).
 */
function parsePollJson(text) {
  if (typeof text !== 'string') return null;
  let obj;
  try { obj = JSON.parse(text); } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  // PowerShell's ConvertTo-Json sometimes unwraps a 1-item array to a string.
  const list = Array.isArray(obj.ableton)
    ? obj.ableton
    : (typeof obj.ableton === 'string' && obj.ableton ? [obj.ableton] : []);
  const abletonOpen = list.some(isAbletonProcessName);
  const foreground = typeof obj.fg === 'string' ? obj.fg : '';
  const focused = abletonOpen && isAbletonProcessName(foreground);
  const hwnd = Number(obj.abletonHwnd);
  return {
    abletonOpen,
    focused,
    foreground,
    abletonHwnd: abletonOpen && Number.isSafeInteger(hwnd) && hwnd > 0 ? hwnd : 0,
  };
}

const POLL_MARKER = '@@POLL@@';

/**
 * PowerShell bootstrap run once in a persistent powershell.exe process.
 * Defines the user32 foreground-window P/Invoke.
 */
const PS_BOOTSTRAP = [
  'try {',
  '  Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class CookTimerFg {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
  '}',
  // Focus Mode: raise Ableton's window over a blocked app. Same assembly
  // load as above; if this type fails, polling still works (CookTimerFg
  // is defined first) and Focus Mode falls back to the overlay.
  'public static class CookTimerWin {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
  '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
  '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
  '}',
  '"@ -ErrorAction Stop',
  '} catch {}',
  `Write-Output "${POLL_MARKER}READY"`,
].join('\r\n');

/**
 * One poll command written to the persistent PowerShell's stdin.
 * Outputs a single line: @@POLL@@{"fg":"...","ableton":[...]}
 * Note: $PID is a PowerShell automatic variable, so we use $fgPid.
 */
const PS_POLL_COMMAND = [
  '$fgName = ""',
  'try {',
  '  $h = [CookTimerFg]::GetForegroundWindow()',
  '  $fgPid = [uint32]0',
  '  [void][CookTimerFg]::GetWindowThreadProcessId($h, [ref]$fgPid)',
  '  if ($fgPid -gt 0) { $fgName = (Get-Process -Id $fgPid -ErrorAction Stop).ProcessName }',
  '} catch {}',
  // One process enumeration serves tracking + Focus Mode (Ableton's main
  // window handle, needed to raise it over blocked apps).
  '$procs = @(Get-Process -ErrorAction SilentlyContinue)',
  '$abProcs = @($procs | Where-Object { $_.ProcessName -match "^Ableton Live" })',
  '$ab = @($abProcs | ForEach-Object { $_.ProcessName })',
  '$abHwnd = 0',
  'foreach ($p in $abProcs) { try { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $abHwnd = $p.MainWindowHandle.ToInt64(); break } } catch {} }',
  `$json = [pscustomobject]@{ fg = $fgName; ableton = $ab; abletonHwnd = $abHwnd } | ConvertTo-Json -Compress`,
  `Write-Output ("${POLL_MARKER}" + $json)`,
].join('; ');

module.exports = {
  ABLETON_PROCESS_RE,
  isAbletonProcessName,
  parsePollJson,
  POLL_MARKER,
  PS_BOOTSTRAP,
  PS_POLL_COMMAND,
};
