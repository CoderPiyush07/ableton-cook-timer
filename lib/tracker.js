'use strict';
/**
 * Pure stopwatch logic for Ableton Cook Timer.
 * No Electron, no I/O — fully unit-testable in Node.
 *
 * Rules:
 * - mode 'focused' (default): counts only while Ableton is open AND focused.
 * - mode 'open': counts while Ableton process is running, focused or not.
 * - session resets when the Ableton process exits.
 * - today / week (Mon-start) / all-time totals persist across restarts.
 * - a single accrual step is capped (default 10s) so system sleep or a
 *   stalled poll can't inflate the timer.
 */

const MAX_STEP_MS = 10000;

function pad2(n) { return String(n).padStart(2, '0'); }

/** Local YYYY-MM-DD for a Date. */
function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Local YYYY-MM-DD of the Monday starting the week containing d. */
function weekKey(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7; // Mon=0 .. Sun=6
  x.setDate(x.getDate() - dow);
  return dateKey(x);
}

/** 3723000 -> "01:02:03" (hours can exceed 24). */
function formatHMS(ms) {
  const totalSec = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

/** 8040000 -> "2h 14m"; 1500000 -> "25m"; 45000 -> "45s"; 0 -> "0m". */
function formatShort(ms) {
  const totalMin = Math.floor(Math.max(0, ms) / 60000);
  if (totalMin >= 60) return `${Math.floor(totalMin / 60)}h ${pad2(totalMin % 60)}m`;
  if (totalMin >= 1) return `${totalMin}m`;
  const s = Math.floor(Math.max(0, ms) / 1000);
  return s > 0 ? `${s}s` : '0m';
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OUTCOMES = ['kept', 'scrapped', 'revisit'];
const MAX_SESSIONS = 500;

/** One-line session intention: trimmed, single line, capped. */
function cleanIntention(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Sanitize saved session records [{id,date,intention,outcome,startedAt,endedAt,ms}]. */
function cleanSessions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const startedAt = Number(r.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) continue;
    out.push({
      id: String(r.id || startedAt),
      date: DATE_RE.test(r.date || '') ? r.date : dateKey(new Date(startedAt)),
      intention: cleanIntention(r.intention),
      outcome: OUTCOMES.includes(r.outcome) ? r.outcome : null,
      startedAt,
      endedAt: Number.isFinite(Number(r.endedAt)) && Number(r.endedAt) > 0 ? Number(r.endedAt) : null,
      ms: Math.round(num(r.ms)),
    });
  }
  return out.slice(-MAX_SESSIONS);
}

/** Sanitize a saved { 'YYYY-MM-DD': ms } map. */
function cleanHistory(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (DATE_RE.test(k) && num(v) > 0) out[k] = num(v);
    }
  }
  return out;
}

/** Sanitize a saved { 'YYYY-MM-DD': [24 hourly ms buckets] } map. */
function cleanHourly(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (!DATE_RE.test(k) || !Array.isArray(v)) continue;
      const buckets = Array.from({ length: 24 }, (_, i) => num(v[i]));
      if (buckets.some((b) => b > 0)) out[k] = buckets;
    }
  }
  return out;
}

/**
 * Chart-ready series for the last `days` days ending today.
 * Missing days are 0. Returns [{ date, ms, isToday }] oldest -> newest.
 */
function buildDailySeries(history, nowMs, days = 7) {
  const clean = cleanHistory(history);
  const now = new Date(nowMs);
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dateKey(d);
    out.push({ date: key, ms: Math.round(clean[key] || 0), isToday: i === 0 });
  }
  return out;
}

/** Summary stats over the last 7 days + streak/best from full history. */
function summarizeHistory(history, nowMs) {
  const clean = cleanHistory(history);
  const series = buildDailySeries(clean, nowMs, 7);
  const last7Ms = series.reduce((a, d) => a + d.ms, 0);
  let bestDay = null;
  for (const [date, ms] of Object.entries(clean)) {
    if (!bestDay || ms > bestDay.ms) bestDay = { date, ms: Math.round(ms) };
  }
  // Streak: consecutive days with time, ending today (or yesterday if
  // today hasn't started yet — the streak isn't broken until a day is missed).
  const now = new Date(nowMs);
  let streak = 0;
  let offset = (clean[dateKey(now)] || 0) > 0 ? 0 : 1;
  for (;;) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    if ((clean[dateKey(d)] || 0) > 0) { streak += 1; offset += 1; } else break;
  }
  return {
    last7Ms,
    dailyAverageMs: Math.round(last7Ms / 7),
    activeDays: series.filter((d) => d.ms > 0).length,
    bestDay,
    streak,
  };
}

class Tracker {
  constructor(saved = {}, opts = {}) {
    this.mode = saved.mode === 'open' ? 'open' : 'focused';
    this.sessionMs = num(saved.sessionMs);
    this.todayMs = num(saved.todayMs);
    this.weekMs = num(saved.weekMs);
    this.allTimeMs = num(saved.allTimeMs);
    const now = new Date(opts.now != null ? opts.now : Date.now());
    this.todayDate = typeof saved.todayDate === 'string' ? saved.todayDate : dateKey(now);
    this.weekStart = typeof saved.weekStart === 'string' ? saved.weekStart : weekKey(now);
    // Daily + hourly history (added in v1.1 for graph stats).
    // Migration: older saves have no history — seed it from the saved
    // "today" total under its own date so nothing already earned is lost.
    // (Week/all-time totals are kept as-is; we don't fabricate past days.)
    this.history = cleanHistory(saved.history);
    this.hourly = cleanHourly(saved.hourly);
    if (this.todayMs > 0 && DATE_RE.test(this.todayDate)) {
      this.history[this.todayDate] = Math.max(this.history[this.todayDate] || 0, this.todayMs);
    }
    this.pruneHourly(now.getTime());
    this.rollover(now.getTime());
    // Session intention (prototype): optional one-line goal per session,
    // marked kept / scrapped / revisit when the session ends.
    this.sessions = cleanSessions(saved.sessions);
    this.draftIntention = cleanIntention(saved.draftIntention);
    this.currentSession = saved.currentSession && typeof saved.currentSession === 'object'
      ? cleanSessions([saved.currentSession])[0] || null : null;
    this.pendingOutcomeId = this.sessions.some(
      (r) => r.id === saved.pendingOutcomeId && !r.outcome)
      ? saved.pendingOutcomeId : null;

    this.abletonOpen = false;
    this.focused = false;
    this.counting = false;
    this.unknown = false; // detection temporarily unavailable: pause, don't reset
    this._seenSample = false;
    this.lastTick = null; // ms timestamp of last update
    this.maxStepMs = opts.maxStepMs != null ? opts.maxStepMs : MAX_STEP_MS;
  }

  /** Hourly buckets are only kept ~5 weeks; daily history is kept forever. */
  pruneHourly(nowMs) {
    const cutoff = new Date(nowMs);
    cutoff.setDate(cutoff.getDate() - 35);
    const cutoffKey = dateKey(cutoff);
    for (const k of Object.keys(this.hourly)) {
      if (k < cutoffKey) delete this.hourly[k];
    }
  }

  /** Reset today/week buckets when the calendar has moved on. */
  rollover(nowMs) {
    const now = new Date(nowMs);
    const dk = dateKey(now);
    const wk = weekKey(now);
    if (dk !== this.todayDate) { this.todayMs = 0; this.todayDate = dk; }
    if (wk !== this.weekStart) { this.weekMs = 0; this.weekStart = wk; }
  }

  setMode(mode, nowMs) {
    // Settle time accrued under the old mode first.
    this.accrue(nowMs);
    this.mode = mode === 'open' ? 'open' : 'focused';
    this.recomputeCounting();
    this.lastTick = nowMs;
  }

  recomputeCounting() {
    if (this.unknown) { this.counting = false; return; }
    this.counting = this.mode === 'open'
      ? this.abletonOpen
      : (this.abletonOpen && this.focused);
  }

  /** Add elapsed counting time between lastTick and nowMs (capped, day-split). */
  accrue(nowMs) {
    if (this.lastTick == null) { this.lastTick = nowMs; return; }
    let from = this.lastTick;
    let delta = nowMs - from;
    this.lastTick = nowMs;
    if (!this.counting || delta <= 0) { this.rollover(nowMs); return; }
    if (delta > this.maxStepMs) {
      // Sleep / stall: only credit the cap, anchored at the end of the gap.
      from = nowMs - this.maxStepMs;
      delta = this.maxStepMs;
    }
    // Split across hour/midnight boundaries so today/week buckets and the
    // daily + hourly graph history all stay exact.
    let cursor = from;
    let remaining = delta;
    while (remaining > 0) {
      const d = new Date(cursor);
      const nextHour = new Date(
        d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1,
      ).getTime();
      const chunk = Math.min(remaining, nextHour - cursor);
      this.rollover(cursor);
      this.sessionMs += chunk;
      this.todayMs += chunk;
      this.weekMs += chunk;
      this.allTimeMs += chunk;
      const dk = dateKey(d);
      this.history[dk] = (this.history[dk] || 0) + chunk;
      if (!this.hourly[dk]) this.hourly[dk] = new Array(24).fill(0);
      this.hourly[dk][d.getHours()] += chunk;
      cursor += chunk;
      remaining -= chunk;
      if (remaining > 0) this.rollover(cursor); // crossed into a new hour/day/week
    }
    this.rollover(nowMs);
  }

  /**
   * Feed a detection sample. Call ~1x/sec.
   * @param {{abletonOpen:boolean, focused:boolean}} sample
   * @param {number} nowMs
   */
  /** Detection is down: freeze counting, keep session/stats untouched. */
  pauseUnknown(nowMs) {
    this.accrue(nowMs);
    this.unknown = true;
    this.counting = false;
    this.lastTick = nowMs;
    return this.snapshot();
  }

  update(sample, nowMs) {
    this.accrue(nowMs);
    this.unknown = false;
    const wasOpen = this.abletonOpen;
    this.abletonOpen = !!sample.abletonOpen;
    this.focused = !!sample.focused && this.abletonOpen;
    if (this.abletonOpen && !wasOpen) this.beginSession(nowMs);
    if ((wasOpen || !this._seenSample) && !this.abletonOpen) {
      // Ableton closed -> session over. Also covers a restored session
      // when Ableton was closed while this app wasn't running.
      this.finalizeSession(nowMs);
      this.sessionMs = 0;
    }
    this._seenSample = true;
    this.recomputeCounting();
    this.lastTick = nowMs;
    return this.snapshot();
  }

  /** Start tracking a session record (adopts any draft intention). */
  beginSession(nowMs) {
    if (this.currentSession) return;
    this.currentSession = {
      id: String(nowMs),
      date: dateKey(new Date(nowMs)),
      intention: this.draftIntention,
      outcome: null,
      startedAt: nowMs,
      endedAt: null,
      ms: Math.round(this.sessionMs),
    };
    this.draftIntention = '';
  }

  /** Set/edit the intention. Before Ableton opens it waits as a draft. */
  setIntention(text, nowMs) {
    const value = cleanIntention(text);
    if (this.abletonOpen) {
      if (!this.currentSession) this.beginSession(nowMs);
      this.currentSession.intention = value;
    } else {
      this.draftIntention = value;
    }
    return this.snapshot();
  }

  /** Close out the current session into history; prompt for outcome. */
  finalizeSession(nowMs) {
    const cur = this.currentSession;
    this.currentSession = null;
    if (!cur) return;
    cur.endedAt = nowMs;
    cur.ms = Math.round(this.sessionMs);
    // Keep sessions that meant something: an intention, or >= 1 minute.
    if (!cur.intention && cur.ms < 60000) return;
    this.sessions.push(cur);
    if (this.sessions.length > MAX_SESSIONS) {
      this.sessions = this.sessions.slice(-MAX_SESSIONS);
    }
    if (cur.intention) this.pendingOutcomeId = cur.id;
  }

  /** Mark a finished session kept / scrapped / revisit (null clears). */
  setOutcome(id, outcome) {
    const rec = this.sessions.find((r) => r.id === String(id));
    if (!rec) return this.snapshot();
    rec.outcome = OUTCOMES.includes(outcome) ? outcome : null;
    if (this.pendingOutcomeId === rec.id && rec.outcome) this.pendingOutcomeId = null;
    return this.snapshot();
  }

  dismissPendingOutcome() {
    this.pendingOutcomeId = null;
    return this.snapshot();
  }

  resetSession(nowMs) {
    this.accrue(nowMs);
    this.sessionMs = 0;
    this.currentSession = null;
    this.lastTick = nowMs;
  }

  resetAll(nowMs) {
    this.sessionMs = 0;
    this.todayMs = 0;
    this.weekMs = 0;
    this.allTimeMs = 0;
    this.history = {};
    this.hourly = {};
    this.sessions = [];
    this.currentSession = null;
    this.draftIntention = '';
    this.pendingOutcomeId = null;
    const now = new Date(nowMs);
    this.todayDate = dateKey(now);
    this.weekStart = weekKey(now);
    this.lastTick = nowMs;
  }

  status() {
    if (this.unknown) return 'unknown';
    if (!this.abletonOpen) return 'closed';
    if (this.counting) return 'cooking';
    return 'paused'; // open but not focused, in focused mode
  }

  snapshot() {
    return {
      mode: this.mode,
      status: this.status(),
      abletonOpen: this.abletonOpen,
      focused: this.focused,
      counting: this.counting,
      unknown: this.unknown,
      sessionMs: Math.round(this.sessionMs),
      todayMs: Math.round(this.todayMs),
      weekMs: Math.round(this.weekMs),
      allTimeMs: Math.round(this.allTimeMs),
      history: { ...this.history },
      hourlyToday: [...(this.hourly[this.todayDate] || new Array(24).fill(0))],
      intention: this.currentSession ? this.currentSession.intention : this.draftIntention,
      sessionsToday: this.sessions.filter((r) => r.date === this.todayDate)
        .map((r) => ({ ...r })),
      pendingOutcome: this.pendingOutcomeId
        ? { ...this.sessions.find((r) => r.id === this.pendingOutcomeId) } : null,
    };
  }

  /** Serializable state for disk (settings live elsewhere). */
  serialize() {
    return {
      mode: this.mode,
      sessionMs: Math.round(this.sessionMs),
      todayMs: Math.round(this.todayMs),
      weekMs: Math.round(this.weekMs),
      allTimeMs: Math.round(this.allTimeMs),
      todayDate: this.todayDate,
      weekStart: this.weekStart,
      history: { ...this.history },
      hourly: JSON.parse(JSON.stringify(this.hourly)),
      sessions: this.sessions.map((r) => ({ ...r })),
      currentSession: this.currentSession
        ? { ...this.currentSession, ms: Math.round(this.sessionMs) } : null,
      draftIntention: this.draftIntention,
      pendingOutcomeId: this.pendingOutcomeId,
    };
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

module.exports = {
  Tracker, formatHMS, formatShort, dateKey, weekKey, MAX_STEP_MS,
  buildDailySeries, summarizeHistory, cleanIntention, OUTCOMES,
};
