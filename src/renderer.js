'use strict';
const $ = (id) => document.getElementById(id);

function pad2(n) { return String(n).padStart(2, '0'); }
function formatHMS(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}
function formatShort(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m >= 60) return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
  if (m >= 1) return `${m}m`;
  const s = Math.floor(Math.max(0, ms) / 1000);
  return s > 0 ? `${s}s` : '0m';
}
function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const STATUS = {
  cooking: ['Cooking', 'Counting — Ableton is focused.'],
  paused: ['Paused', 'Ableton is open but not focused. Click back in to resume.'],
  closed: ['Ableton closed', 'Open Ableton and the clock starts.'],
  unknown: ['Looking for Ableton', 'One moment…'],
};
const DISCORD_TEXT = {
  'no-client-id': 'Connecting to Discord…',
  connecting: 'Connecting to Discord…',
  connected: 'Connected',
  'discord-not-running': 'Discord not running',
};

let range = 7;
let lastState = null;
let clientIdDirty = false;
$('clientId').addEventListener('input', () => { clientIdDirty = true; });
let assetKeyDirty = false;
$('assetKey').addEventListener('input', () => { assetKeyDirty = true; });

function sanitizeAssetKey(value) {
  const trimmed = String(value == null ? '' : value).trim();
  // Image URLs pass through unmangled; anything else is an art-asset key.
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed.toLowerCase()
    .replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '')
    .replace(/^[_-]+|[_-]+$/g, '');
}

/* ---------- charts ---------- */
function dailySeries(history, days) {
  const out = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dateKey(d);
    out.push({
      date: key,
      ms: Math.round((history && history[key]) || 0),
      isToday: i === 0,
      label: i === 0 ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' }),
      fullLabel: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
    });
  }
  return out;
}

function renderChart(state) {
  const series = dailySeries(state.history, range);
  const max = Math.max(...series.map((d) => d.ms), 0);
  const chart = $('chart');
  chart.classList.toggle('dense', range === 14);
  $('rangeLabel').textContent = String(range);
  $('range7').classList.toggle('active', range === 7);
  $('range14').classList.toggle('active', range === 14);
  $('chartMax').textContent = max > 0 ? formatShort(max) : '';
  $('chartEmpty').classList.toggle('hidden', max > 0);

  // Rebuild only when the shape/values meaningfully change (avoid flicker
  // from the 1s state push); heights still animate via CSS transition.
  const signature = series.map((d) => Math.round(d.ms / 60000)).join(',');
  if (chart.dataset.signature === signature && chart.children.length === series.length) return;
  chart.dataset.signature = signature;
  chart.innerHTML = '';
  for (const day of series) {
    const col = document.createElement('div');
    col.className = 'bar-col' + (day.isToday ? ' today' : '');
    col.title = `${day.fullLabel} — ${formatShort(day.ms)}`;
    const value = document.createElement('div');
    value.className = 'bar-value';
    value.textContent = day.ms > 0 ? formatShort(day.ms) : '';
    const bar = document.createElement('div');
    bar.className = 'bar';
    // Leave headroom for the value label above the tallest bar.
    bar.style.height = max > 0 ? `${Math.max(1.5, (day.ms / max) * 86)}%` : '1.5%';
    const label = document.createElement('div');
    label.className = 'bar-label';
    label.textContent = range === 14 && !day.isToday
      ? day.label.slice(0, 1)
      : day.label;
    col.append(value, bar, label);
    chart.appendChild(col);
  }
}

function renderSummary(state) {
  const history = state.history || {};
  const series = dailySeries(history, 7);
  const last7 = series.reduce((a, d) => a + d.ms, 0);
  let best = null;
  for (const [date, ms] of Object.entries(history)) {
    if (!best || ms > best.ms) best = { date, ms };
  }
  let streak = 0;
  const now = new Date();
  let offset = (history[dateKey(now)] || 0) > 0 ? 0 : 1;
  for (;;) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    if ((history[dateKey(d)] || 0) > 0) { streak += 1; offset += 1; } else break;
  }
  $('sumWeek').textContent = formatShort(last7);
  $('sumAvg').textContent = formatShort(last7 / 7);
  $('sumBest').textContent = best ? formatShort(best.ms) : '—';
  $('sumBest').title = best
    ? new Date(`${best.date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
  $('sumStreak').textContent = String(streak);
}

function renderHourly(state) {
  const buckets = state.hourlyToday || new Array(24).fill(0);
  const max = Math.max(...buckets, 0);
  const wrap = $('hourly');
  const signature = buckets.map((b) => Math.round(b / 60000)).join(',');
  if (wrap.dataset.signature === signature && wrap.children.length === 24) return;
  wrap.dataset.signature = signature;
  wrap.innerHTML = '';
  const nowHour = new Date().getHours();
  buckets.forEach((ms, hour) => {
    const bar = document.createElement('div');
    bar.className = 'hour-bar' + (hour === nowHour && ms > 0 ? ' now' : '');
    bar.style.height = max > 0 ? `${Math.max(4, (ms / max) * 100)}%` : '4%';
    const label = hour === 0 ? '12am' : hour < 12 ? `${hour}am` : hour === 12 ? '12pm' : `${hour - 12}pm`;
    bar.title = `${label} — ${formatShort(ms)}`;
    wrap.appendChild(bar);
  });
}

/* ---------- main render ---------- */
function render(state) {
  renderWindowControls(state);
  if (!state) return;
  lastState = state;
  const [statusWord, statusHint] = STATUS[state.status] || [state.status, ''];
  $('statusText').textContent = statusWord;
  $('statusDot').className = `dot ${state.status}`;
  $('statusHint').textContent = state.mode === 'open' && state.status === 'cooking'
    ? 'Counting while Ableton is open.'
    : statusHint;
  $('sessionTime').textContent = formatHMS(state.sessionMs);
  $('todayTime').textContent = formatShort(state.todayMs);
  $('weekTime').textContent = formatShort(state.weekMs);
  $('allTime').textContent = formatShort(state.allTimeMs);

  renderChart(state);
  renderSummary(state);
  renderHourly(state);
  renderIntention(state);

  $('modeFocused').classList.toggle('active', state.mode === 'focused');
  $('modeOpen').classList.toggle('active', state.mode === 'open');
  $('modeHint').textContent = state.mode === 'focused'
    ? 'Counts only while Ableton is the focused window.'
    : 'Counts whenever Ableton is open, even alt-tabbed.';

  $('discordStatus').textContent = DISCORD_TEXT[state.discordStatus] || state.discordStatus;
  const discordDotClass = 'dot ' + (state.discordStatus === 'connected' ? 'on' : 'warn');
  $('discordDot').className = discordDotClass;
  $('discordModalDot').className = discordDotClass;
  if (!clientIdDirty && document.activeElement !== $('clientId')) {
    $('clientId').value = state.settings.discordClientId || '';
  }
  if (!assetKeyDirty && document.activeElement !== $('assetKey')) {
    $('assetKey').value = state.settings.discordAssetKey ?? '';
  }

  $('optPluginSearch').checked = state.settings.pluginSearch !== false;
  $('pluginBtn').classList.toggle('hidden', state.settings.pluginSearch === false);
  $('optTop').checked = !!state.settings.alwaysOnTop;
  $('optLogin').checked = !!state.settings.startOnLogin;
  $('optTray').checked = !!state.settings.hideToTray;

  $('simBar').classList.toggle('hidden', !state.simulation);

  renderFocus(state.focus);
}

/* ---------- session intention (prototype) ---------- */
let intentionDirty = false;
const OUTCOME_LABEL = { kept: '✅ kept', scrapped: '🗑️ scrapped', revisit: '🔁 revisit' };
const OUTCOME_CYCLE = [null, 'kept', 'scrapped', 'revisit'];

function renderIntention(state) {
  const input = $('intentionInput');
  if (!intentionDirty && document.activeElement !== input) {
    input.value = state.intention || '';
  }
  const pending = state.pendingOutcome;
  $('outcomeCard').classList.toggle('hidden', !pending);
  if (pending) {
    $('outcomeIntention').textContent =
      `“${pending.intention}” · ${formatShort(pending.ms)} cooked`;
    $('outcomeCard').dataset.id = pending.id;
  }
  const list = $('sessionsToday');
  const rows = [...(state.sessionsToday || [])].reverse();
  const signature = rows.map((r) => `${r.id}:${r.outcome}:${Math.round(r.ms / 60000)}`).join('|');
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.innerHTML = '';
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'sessions-empty';
    empty.textContent = 'No finished sessions yet today.';
    list.appendChild(empty);
    return;
  }
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'session-row';
    const name = document.createElement('span');
    name.className = 'session-intention' + (r.intention ? '' : ' none');
    name.textContent = r.intention || 'no intention set';
    name.title = name.textContent;
    const ms = document.createElement('span');
    ms.className = 'session-ms';
    ms.textContent = formatShort(r.ms);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'outcome-chip' + (r.outcome ? ` ${r.outcome}` : '');
    chip.textContent = r.outcome ? OUTCOME_LABEL[r.outcome] : 'mark…';
    chip.title = 'Click to change: kept → scrapped → revisit';
    chip.addEventListener('click', async () => {
      const next = OUTCOME_CYCLE[(OUTCOME_CYCLE.indexOf(r.outcome) + 1) % OUTCOME_CYCLE.length];
      render(await window.cook.setOutcome(r.id, next));
    });
    row.append(name, ms, chip);
    list.appendChild(row);
  }
}

$('intentionInput').addEventListener('input', () => { intentionDirty = true; });
async function saveIntention() {
  if (!intentionDirty) return;
  intentionDirty = false;
  render(await window.cook.setIntention($('intentionInput').value));
}
$('intentionInput').addEventListener('blur', saveIntention);
$('intentionInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveIntention(); $('intentionInput').blur(); }
});
document.querySelectorAll('.outcome-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    render(await window.cook.setOutcome($('outcomeCard').dataset.id, btn.dataset.outcome));
  });
});
$('outcomeSkip').addEventListener('click', async () => {
  render(await window.cook.dismissPendingOutcome());
});

/* ---------- focus mode ---------- */
function renderFocus(focus) {
  const on = !!(focus && focus.on);
  document.body.classList.toggle('focus-active', on);
  const btn = $('focusBtn');
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  $('focusDot').className = 'dot ' + (on ? 'on' : 'off');
  const browserName = (focus && focus.browserName) || 'your browser';
  btn.title = focus && focus.shortcutOk === false
    ? `Focus mode: only Ableton + ${browserName} (Ctrl+Shift+F is taken by another app — use this button or the tray)`
    : `Focus mode: only Ableton + ${browserName} (Ctrl+Shift+F to toggle)`;

  $('focusBanner').classList.toggle('hidden', !on);
  if (on) {
    const text = $('focusBannerText');
    text.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = 'FOCUS MODE';
    text.append(strong, document.createTextNode(
      focus.blockedApp
        ? ` — ${focus.blockedApp} is blocked. Only Ableton + ${browserName}`
        : ` — only Ableton + ${browserName}`));
  }

  // Overlay wording names the actual default browser when known
  // ("Only Ableton + Brave"), else "your browser".
  const overlayTitle = $('focusOverlayTitle');
  overlayTitle.textContent = '';
  overlayTitle.append(
    document.createTextNode('Locked in.'),
    document.createElement('br'),
    document.createTextNode(`Only Ableton + ${browserName}.`));
  $('focusOverlayHint').textContent =
    `Open Ableton or ${browserName}, or exit focus mode:`;

  // Full overlay only while a blocked app is being kept out (Ableton not
  // running, or Windows refused to raise it). In Ableton/browser/here it
  // stays hidden and just the banner shows.
  const showOverlay = on && !!focus.blockedApp;
  $('focusOverlay').classList.toggle('hidden', !showOverlay);
  if (showOverlay) $('focusBlockedApp').textContent = focus.blockedApp;
}

/* ---------- events ---------- */
$('range7').addEventListener('click', () => { range = 7; if (lastState) render(lastState); });
$('range14').addEventListener('click', () => { range = 14; if (lastState) render(lastState); });

$('focusBtn').addEventListener('click', async () => render(await window.cook.toggleFocus()));
$('focusOffBtn').addEventListener('click', async () => render(await window.cook.setFocus(false)));
$('focusOverlayOff').addEventListener('click', async () => render(await window.cook.setFocus(false)));

$('modeFocused').addEventListener('click', async () => render(await window.cook.setMode('focused')));
$('modeOpen').addEventListener('click', async () => render(await window.cook.setMode('open')));

$('discordBtn').addEventListener('click', () => {
  $('discordModal').classList.remove('hidden');
});
$('discordClose').addEventListener('click', () => $('discordModal').classList.add('hidden'));
$('discordModal').addEventListener('click', (e) => {
  if (e.target === $('discordModal')) $('discordModal').classList.add('hidden');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('discordModal').classList.add('hidden');
});

$('saveClientId').addEventListener('click', async () => {
  const value = $('clientId').value.trim();
  if (value && !/^\d{17,20}$/.test(value)) {
    $('discordStatus').textContent = 'That doesn’t look like a Client ID — it should be a long number (the Application ID).';
    return;
  }
  clientIdDirty = false;
  assetKeyDirty = false;
  const assetKey = sanitizeAssetKey($('assetKey').value);
  $('assetKey').value = assetKey;
  await window.cook.setSetting('discordAssetKey', assetKey);
  render(await window.cook.setSetting('discordClientId', value));
});
$('clientId').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('saveClientId').click();
});
$('assetKey').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('saveClientId').click();
});
$('resetDiscordDefault').addEventListener('click', async () => {
  clientIdDirty = false;
  assetKeyDirty = false;
  $('clientId').value = '';
  $('assetKey').value = '';
  await window.cook.setSetting('discordAssetKey', '');
  render(await window.cook.setSetting('discordClientId', ''));
});
$('openDev').addEventListener('click', () => window.cook.openDiscordDev());

/* Plugin search: hero pill in the topbar next to Focus (click opens
   the overlay) + footer toggle — a permanent built-in feature,
   no announcement toast. In Ableton, Ctrl+Shift+Space opens it. */
$('pluginBtn').addEventListener('click', () => { window.cook.openPluginSearch().catch(() => {}); });
$('optPluginSearch').addEventListener('change', async (e) => render(await window.cook.setSetting('pluginSearch', e.target.checked)));

$('optTop').addEventListener('change', async (e) => render(await window.cook.setSetting('alwaysOnTop', e.target.checked)));
$('optLogin').addEventListener('change', async (e) => render(await window.cook.setSetting('startOnLogin', e.target.checked)));
$('optTray').addEventListener('change', async (e) => render(await window.cook.setSetting('hideToTray', e.target.checked)));

$('resetSession').addEventListener('click', async () => {
  if (window.confirm('Reset this session timer to zero?')) {
    render(await window.cook.resetSession());
  }
});
$('resetAll').addEventListener('click', async () => {
  if (window.confirm('Reset ALL stats (session, today, week, all time and graph history)? No undo.')) {
    render(await window.cook.resetAll());
  }
});

$('simClosed').addEventListener('click', async () => render(await window.cook.simSet({ abletonOpen: false, focused: false })));
$('simPaused').addEventListener('click', async () => render(await window.cook.simSet({ abletonOpen: true, focused: false })));
$('simCooking').addEventListener('click', async () => render(await window.cook.simSet({ abletonOpen: true, focused: true })));

/* ---------- auto-update banner ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
let updateDismissedFor = null; // version the user dismissed this session
let upToDateTimer = null;

function renderUpdate(u) {
  if (!u) return;
  const banner = $('updateBanner');
  const text = $('updateText');
  const action = $('updateAction');
  const progress = $('updateProgress');
  const show = (html, actionLabel) => {
    text.innerHTML = html;
    banner.classList.remove('hidden');
    if (actionLabel) {
      action.textContent = actionLabel;
      action.classList.remove('hidden');
      action.disabled = false;
    } else {
      action.classList.add('hidden');
    }
  };
  progress.classList.add('hidden');

  switch (u.status) {
    case 'available':
      if (updateDismissedFor === u.version && !u.manual) { banner.classList.add('hidden'); return; }
      show(`<strong>Update available — v${esc(u.version)}</strong>${u.notes ? ` · ${esc(u.notes)}` : ''}`, 'Update now');
      break;
    case 'downloading':
      show(`<strong>Downloading v${esc(u.version || '')}…</strong> ${u.percent}%`, null);
      progress.classList.remove('hidden');
      $('updateProgressBar').style.width = `${u.percent}%`;
      break;
    case 'downloaded':
      show(`<strong>v${esc(u.version)} ready</strong> · Restart to finish updating. Your stats stay put.`, 'Restart to update');
      break;
    case 'checking':
      if (u.manual) show('Checking for updates…', null);
      else banner.classList.add('hidden');
      break;
    case 'up-to-date':
      if (u.manual) {
        show(`<strong>You’re up to date</strong> · v${esc(u.currentVersion)}`, null);
        clearTimeout(upToDateTimer);
        upToDateTimer = setTimeout(() => banner.classList.add('hidden'), 4000);
      } else banner.classList.add('hidden');
      break;
    case 'error':
      // Silent for background checks; gentle note for manual ones.
      if (u.manual) show(esc(u.message) || 'Couldn’t check for updates.', 'Try again');
      else banner.classList.add('hidden');
      break;
    case 'unsupported':
      if (u.manual) show('Updates work in the installed Windows app.', null);
      else banner.classList.add('hidden');
      break;
    case 'store':
      // Microsoft Store build: the Store delivers updates, so there is
      // nothing to check here — hide the Updates button and the banner.
      $('updatesBtn').classList.add('hidden');
      banner.classList.add('hidden');
      break;
    default: // idle
      banner.classList.add('hidden');
  }
}

let lastUpdateState = null;
function handleUpdate(u) { lastUpdateState = u; renderUpdate(u); }

$('updatesBtn').addEventListener('click', async () => {
  updateDismissedFor = null;
  handleUpdate(await window.cook.checkUpdates());
});
$('updateAction').addEventListener('click', async () => {
  const u = lastUpdateState;
  if (!u) return;
  $('updateAction').disabled = true;
  if (u.status === 'available') handleUpdate(await window.cook.downloadUpdate());
  else if (u.status === 'downloaded') await window.cook.installUpdate();
  else if (u.status === 'error') handleUpdate(await window.cook.checkUpdates());
});
$('updateDismiss').addEventListener('click', async () => {
  if (lastUpdateState && lastUpdateState.version) updateDismissedFor = lastUpdateState.version;
  $('updateBanner').classList.add('hidden');
  handleUpdate(await window.cook.dismissUpdate());
});

window.cook.onUpdateState(handleUpdate);
window.cook.getUpdateState().then(handleUpdate).catch(() => { /* older preload */ });

/* Built-in window controls (frameless topbar titlebar, all builds).
   Double-clicking the topbar (not on a button) toggles maximize,
   like a native titlebar. */
for (const [id, action] of [['winMin', 'minimize'], ['winMax', 'maximize'], ['winClose', 'close']]) {
  const el = $(id);
  if (el) el.addEventListener('click', () => window.cook.windowControl(action));
}
const topbarEl = document.querySelector('.topbar');
if (topbarEl) topbarEl.addEventListener('dblclick', (e) => {
  if (!e.target.closest('button, input, a')) window.cook.windowControl('maximize');
});
function renderWindowControls(state) {
  const custom = !!(state && state.customTitlebar);
  document.body.classList.toggle('custom-titlebar', custom);
  const controls = $('windowControls');
  if (controls) controls.classList.toggle('hidden', !custom);
  const maximized = !!(state && state.windowMaximized);
  const maxIcon = $('winMaxIcon');
  const restoreIcon = $('winRestoreIcon');
  if (maxIcon) maxIcon.classList.toggle('hidden', maximized);
  if (restoreIcon) restoreIcon.classList.toggle('hidden', !maximized);
  const maxBtn = $('winMax');
  if (maxBtn) {
    maxBtn.title = maximized ? 'Restore' : 'Maximize';
    maxBtn.setAttribute('aria-label', maxBtn.title);
  }
}

window.cook.onState(render);
window.cook.getState().then(render);
