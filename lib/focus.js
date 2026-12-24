'use strict';
/**
 * Focus Mode logic (pure, testable — no Electron, no Windows calls).
 *
 * When ON, only Ableton Live, the user's default browser (detected from
 * the Windows registry — see lib/browser.js) and Ableton Cook Timer itself
 * may be the foreground app. Other browsers are blocked like any app. Anything else gets bounced: Ableton is brought
 * to front if it's running, otherwise the Cook Timer window shows a focus
 * overlay. Other apps are NEVER closed/killed (that could lose user work).
 *
 * Safety rules baked in here:
 *  - Focus Mode always starts OFF on launch (main.js never persists it), so
 *    a crash/restart can never lock the user out.
 *  - Toggling off works in every state — including when Ableton and the
 *    browser are both closed and a blocked app is foreground. The global shortcut,
 *    tray item and in-app button all call the same toggle().
 *  - Bounces are throttled so a stubborn app can't cause a flicker loop or
 *    peg the CPU, and after a few failed attempts to raise Ableton we fall
 *    back to the overlay instead of fighting Windows' foreground lock.
 */
const { isAbletonProcessName } = require('./ableton');
const {
  fallbackBrowser, allowedExeNames, browserDisplayName, cleanExeName,
} = require('./browser');

const FOCUS_SHORTCUT = 'CommandOrControl+Shift+F'; // Electron accelerator
const FOCUS_SHORTCUT_LABEL = 'Ctrl+Shift+F';

// Minimum gap between interventions (bounce / overlay re-show).
const BOUNCE_MIN_INTERVAL_MS = 600;
// After this many consecutive attempts to raise Ableton while the same
// blocked app stays foreground, show the overlay instead (foreground lock
// is probably refusing us; the overlay always works).
const MAX_ABLETON_BOUNCES = 4;

// Windows system surfaces that must never be bounced away: bouncing a UAC
// prompt or the lock screen could hide a security prompt from the user.
// These are transient OS dialogs, not apps the user can "use" to procrastinate.
const SYSTEM_SURFACES = new Set([
  'consent', // UAC elevation prompt
  'lockapp', // Windows lock screen
  'logonui', // sign-in screen
  'credentialuibroker', // credential picker
]);

function cleanName(name) {
  return typeof name === 'string' ? name.trim().replace(/\.exe$/i, '') : '';
}

/**
 * Classify a foreground process name:
 *   'ableton' | 'browser' | 'self' | 'system' | 'none' | 'blocked'
 * `browser` is the detected default-browser descriptor (lib/browser.js);
 * with none/fallback, common browsers are allowed so a failed registry
 * read never locks the user out of browsing. With a detected browser,
 * ONLY that exe is allowed — other browsers classify as 'blocked'.
 * 'none' = no foreground window reported (desktop transition etc.) — never
 * intervene on that, it's usually a momentary gap between windows.
 */
function classifyForeground(name, browser) {
  const clean = cleanName(name);
  if (!clean) return 'none';
  if (isAbletonProcessName(clean)) return 'ableton';
  const lower = clean.toLowerCase();
  // 'cook with ableton' = v1.4.0+ exe name; legacy name kept for old builds.
  if (lower === 'cook with ableton' || lower === 'ableton cook timer') return 'self';
  if (SYSTEM_SURFACES.has(lower)) return 'system';
  if (allowedExeNames(browser).includes(cleanExeName(clean))) return 'browser';
  return 'blocked';
}

function isAllowedForeground(name, browser) {
  const cls = classifyForeground(name, browser);
  return cls === 'ableton' || cls === 'browser' || cls === 'self'
    || cls === 'system' || cls === 'none';
}

class FocusGuard {
  constructor() {
    // Deliberately NOT restored from disk: every launch starts OFF.
    this.on = false;
    // Detected default browser; fallback (common browsers) until the
    // registry read succeeds. Refreshed by main.js on toggle + periodically.
    this.browser = fallbackBrowser();
    this.blockedApp = null; // display name of the app currently being blocked
    this.lastInterventionAt = 0;
    this.abletonBounceAttempts = 0;
    this.overlayShown = false;
  }

  /** Cache the detected default browser (null/invalid -> fallback). */
  setBrowser(browser) {
    this.browser = (browser && typeof browser === 'object' && (browser.exeName || browser.fallback))
      ? browser
      : fallbackBrowser();
    return this.snapshot();
  }

  get browserName() {
    return browserDisplayName(this.browser);
  }

  snapshot() {
    return {
      on: this.on,
      blockedApp: this.on ? this.blockedApp : null,
      browserName: this.browserName,
      browserExe: this.browser && !this.browser.fallback ? this.browser.exeName : '',
      browserFallback: !!(this.browser && this.browser.fallback),
    };
  }

  /** Flip on/off. Always works, in every state — the escape hatch. */
  toggle() {
    return this.setOn(!this.on);
  }

  setOn(on) {
    this.on = !!on;
    // Reset intervention bookkeeping on every transition so turning focus
    // on acts immediately and turning it off leaves nothing stuck.
    this.blockedApp = null;
    this.lastInterventionAt = 0;
    this.abletonBounceAttempts = 0;
    this.overlayShown = false;
    return this.snapshot();
  }

  /**
   * Decide what to do for one foreground sample.
   * sample: { foreground, abletonOpen, abletonHwnd }
   * Returns { action, blockedApp } where action is one of:
   *   'none'           — allowed app (or focus off): do nothing
   *   'bounce-ableton' — bring Ableton Live to the front
   *   'show-overlay'   — show Cook Timer window + focus overlay
   *   'throttled'      — blocked, but intervened too recently; wait
   */
  decide(sample, now = Date.now()) {
    if (!this.on) return { action: 'none', blockedApp: null };
    const fg = sample ? sample.foreground : '';
    const cls = classifyForeground(fg, this.browser);
    if (cls !== 'blocked') {
      // Back in an allowed app: clear the blocked state so the overlay
      // hides and the next violation starts fresh.
      this.blockedApp = null;
      this.abletonBounceAttempts = 0;
      this.overlayShown = false;
      return { action: 'none', blockedApp: null };
    }

    const name = cleanName(fg);
    if (name !== this.blockedApp) {
      // A different app came forward: fresh attempt budget for it.
      this.blockedApp = name;
      this.abletonBounceAttempts = 0;
      this.overlayShown = false;
    }

    if (now - this.lastInterventionAt < BOUNCE_MIN_INTERVAL_MS) {
      return { action: 'throttled', blockedApp: this.blockedApp };
    }

    const canRaiseAbleton = !!(sample && sample.abletonOpen && sample.abletonHwnd);
    if (canRaiseAbleton && this.abletonBounceAttempts < MAX_ABLETON_BOUNCES) {
      this.abletonBounceAttempts += 1;
      this.lastInterventionAt = now;
      return { action: 'bounce-ableton', blockedApp: this.blockedApp };
    }

    // Ableton isn't running (or Windows won't let us raise it): overlay.
    // Re-showing is throttled by the same interval, so if the user clicks
    // back into the blocked app the overlay returns, but never flickers.
    this.overlayShown = true;
    this.lastInterventionAt = now;
    return { action: 'show-overlay', blockedApp: this.blockedApp };
  }
}

/**
 * PowerShell one-liner (for the persistent helper) that brings a window
 * handle to the foreground. Uses the AttachThreadInput trick plus an Alt
 * key tap to get past Windows' foreground lock, and restores the window
 * first if it's minimised. hwnd is validated to a plain integer so nothing
 * untrusted can be interpolated into the shell.
 */
function psFocusWindowCommand(hwnd) {
  const n = Number(hwnd);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return [
    'try {',
    `$h = [IntPtr]${n}`,
    'if ([CookTimerWin]::IsIconic($h)) { [void][CookTimerWin]::ShowWindow($h, 9) }',
    '$fg = [CookTimerWin]::GetForegroundWindow()',
    '$fgPid = [uint32]0',
    '$fgThread = [CookTimerWin]::GetWindowThreadProcessId($fg, [ref]$fgPid)',
    '$curThread = [CookTimerWin]::GetCurrentThreadId()',
    'if ($fgThread -ne 0 -and $fgThread -ne $curThread) { [void][CookTimerWin]::AttachThreadInput($curThread, $fgThread, $true) }',
    '[CookTimerWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)',
    '[CookTimerWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)',
    '[void][CookTimerWin]::BringWindowToTop($h)',
    '[void][CookTimerWin]::SetForegroundWindow($h)',
    'if ($fgThread -ne 0 -and $fgThread -ne $curThread) { [void][CookTimerWin]::AttachThreadInput($curThread, $fgThread, $false) }',
    '} catch {}',
  ].join('; ');
}

module.exports = {
  FOCUS_SHORTCUT,
  FOCUS_SHORTCUT_LABEL,
  BOUNCE_MIN_INTERVAL_MS,
  MAX_ABLETON_BOUNCES,
  classifyForeground,
  isAllowedForeground,
  FocusGuard,
  psFocusWindowCommand,
};
