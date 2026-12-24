'use strict';
/**
 * Discord Rich Presence over the local IPC named pipe.
 * Pure packet/payload helpers (testable) + a small client class.
 * Rich Presence only — no user token, no self-bot anything.
 */
const net = require('net');
const { formatShort } = require('./tracker');

const OPCODES = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

/** Encode one IPC packet: int32 LE opcode, int32 LE length, JSON payload. */
function encodePacket(op, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/** Streaming decoder: feed chunks, get back complete {op, payload} packets. */
class PacketDecoder {
  constructor() { this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const packets = [];
    for (;;) {
      if (this.buf.length < 8) break;
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (len < 0 || len > 1024 * 1024) { this.buf = Buffer.alloc(0); break; }
      if (this.buf.length < 8 + len) break;
      const body = this.buf.subarray(8, 8 + len).toString('utf8');
      this.buf = this.buf.subarray(8 + len);
      let payload = null;
      try { payload = JSON.parse(body); } catch { /* keep null */ }
      packets.push({ op, payload });
    }
    return packets;
  }
}

function handshakePayload(clientId) {
  return { v: 1, client_id: String(clientId) };
}

let nonceCounter = 0;
function setActivityPayload(pid, activity) {
  nonceCounter += 1;
  return {
    cmd: 'SET_ACTIVITY',
    args: { pid, activity: activity || null },
    nonce: `cook-${Date.now()}-${nonceCounter}`,
  };
}

// Empty by default: use the built-in logo URL below. (Omitting `assets`
// does NOT make Discord fall back to the application icon — it shows a
// question-mark placeholder — and the shared application has no uploaded
// Rich Presence art assets, so an external image URL is sent instead.)
const DEFAULT_ASSET_KEY = '';
// v1.1/v1.2.0 shipped this as the automatic default even though no such
// art asset exists on the shared application. Saved values equal to it are
// migrated to empty (built-in logo) on load.
const LEGACY_DEFAULT_ASSET_KEY = 'ableton';

/**
 * Shared Discord application shipped with the app (public Application ID,
 * safe to embed — it is not a secret/token). This makes Rich Presence work
 * automatically for end users, like Spotify/games: no per-user Discord
 * developer setup. A saved custom ID (Advanced settings) overrides it;
 * empty/missing saved ID always means "use this embedded default".
 */
const DEFAULT_DISCORD_CLIENT_ID = '1583751344966078528';

// External URL of the shared Discord application's icon, sent directly as
// assets.large_image (Discord RPC accepts an HTTPS image URL there instead
// of an uploaded art-asset key). This is the fallback logo: at startup the
// app also asks Discord for the application's CURRENT icon hash (see
// resolveBuiltInLogoUrl) so changing the App Icon in the developer portal
// updates the logo for everyone automatically. If that lookup ever stops
// working and the icon is changed, update the hash in this URL by hand.
const BUILT_IN_LOGO_URL =
  `https://cdn.discordapp.com/app-icons/${DEFAULT_DISCORD_CLIENT_ID}/c43900d785858a1414a1552c1cf1f404.png?size=1024`;

/** Public CDN URL for a Discord application's icon. */
function discordAppIconUrl(clientId, iconHash) {
  const id = String(clientId == null ? '' : clientId).trim();
  const hash = String(iconHash == null ? '' : iconHash).trim();
  if (!/^\d{17,20}$/.test(id) || !/^[a-z0-9_]+$/i.test(hash)) return '';
  return `https://cdn.discordapp.com/app-icons/${id}/${hash}.png?size=1024`;
}

/**
 * Resolve the shared application's current icon URL from Discord's public
 * application endpoint, so a future App Icon change reaches every user
 * without an app update. Never throws and never blocks presence: any
 * failure (offline, timeout, unexpected payload) returns the hardcoded
 * fallback URL. One unauthenticated GET to discord.com per app launch.
 */
async function resolveBuiltInLogoUrl(opts = {}) {
  const fallback = opts.fallback || BUILT_IN_LOGO_URL;
  const fetchImpl = 'fetchImpl' in opts
    ? opts.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return fallback;
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : 5000;
  let controller = null;
  let timer = null;
  try {
    const init = { headers: { accept: 'application/json' } };
    if (typeof AbortController === 'function' && timeoutMs > 0) {
      controller = new AbortController();
      init.signal = controller.signal;
      timer = setTimeout(() => controller.abort(), timeoutMs);
      if (timer.unref) timer.unref();
    }
    const res = await fetchImpl(
      `https://discord.com/api/v10/applications/${DEFAULT_DISCORD_CLIENT_ID}/rpc`, init);
    if (!res || !res.ok) return fallback;
    const data = await res.json();
    return discordAppIconUrl(DEFAULT_DISCORD_CLIENT_ID, data && data.icon) || fallback;
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Resolve the effective Client ID: custom if saved, else the embedded default. */
function resolveDiscordClientId(savedClientId) {
  const clean = String(savedClientId == null ? '' : savedClientId).trim();
  return clean || DEFAULT_DISCORD_CLIENT_ID;
}

/**
 * Sanitise the Advanced icon override.
 * - undefined / null / empty / whitespace-only -> '' (the default:
 *   the built-in logo URL is sent as large_image).
 * - an http(s):// image URL -> passed through trimmed, unmangled
 *   (Discord RPC accepts an external URL as large_image).
 * - anything else is treated as an uploaded art-asset key: Discord asset
 *   names are lowercase alphanumeric / underscore / hyphen, so it is
 *   lowercased, spaces become underscores, other invalid characters are
 *   stripped.
 */
function sanitizeAssetKey(value) {
  if (value === undefined) return DEFAULT_ASSET_KEY;
  const trimmed = String(value == null ? '' : value).trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[_-]+|[_-]+$/g, '');
}

/**
 * Resolve a saved asset-key setting, migrating the old automatic default.
 * A saved "ableton" from v1.1/v1.2.0 was almost certainly never explicitly
 * chosen and points at a non-existent art asset, so it becomes empty
 * (built-in logo) unless it was explicitly saved by this version
 * (explicit=true, recorded when the Advanced field is saved).
 * Any other custom key or image URL is respected.
 */
function resolveDiscordAssetKey(savedAssetKey, explicit = false) {
  const clean = sanitizeAssetKey(savedAssetKey);
  if (clean === LEGACY_DEFAULT_ASSET_KEY && !explicit) return DEFAULT_ASSET_KEY;
  return clean;
}

/**
 * Build the Rich Presence activity from a tracker snapshot.
 * Returns null when Ableton is closed (presence should be cleared).
 * - counting: running elapsed timer via timestamps.start = now - session.
 * - paused (open, not focused): static text, no running timestamp.
 * - assetKey: optional Advanced override — an uploaded art-asset key or
 *   an external image URL. Empty/omitted (the default) sends the built-in
 *   logo URL, so the logo shows automatically with no uploads by anyone.
 * - builtInLogoUrl: current shared-app icon URL (runtime-resolved at
 *   startup); defaults to the hardcoded BUILT_IN_LOGO_URL fallback.
 */
function buildActivity(snapshot, nowMs, assetKey, builtInLogoUrl) {
  if (!snapshot || !snapshot.abletonOpen) return null;
  const override = sanitizeAssetKey(assetKey);
  const largeImage = override || builtInLogoUrl || BUILT_IN_LOGO_URL;
  const assets = { assets: { large_image: largeImage, large_text: 'Ableton Live' } };
  if (snapshot.counting) {
    return {
      details: 'Cooking in Ableton Live 🎧',
      state: `Today: ${formatShort(snapshot.todayMs)} locked in`,
      timestamps: { start: Math.floor((nowMs - snapshot.sessionMs) / 1000) },
      ...assets,
      instance: false,
    };
  }
  return {
    details: 'In Ableton Live (paused) ⏸',
    state: `Session ${formatShort(snapshot.sessionMs)} • Today ${formatShort(snapshot.todayMs)}`,
    ...assets,
    instance: false,
  };
}

/** Candidate IPC pipe paths (Windows named pipes / unix sockets). */
function ipcPaths(platform = process.platform, env = process.env) {
  const paths = [];
  if (platform === 'win32') {
    for (let i = 0; i < 10; i++) paths.push(`\\\\.\\pipe\\discord-ipc-${i}`);
  } else {
    const base = env.XDG_RUNTIME_DIR || env.TMPDIR || '/tmp';
    for (let i = 0; i < 10; i++) paths.push(`${base}/discord-ipc-${i}`);
  }
  return paths;
}

/**
 * Minimal Rich Presence client.
 * status: 'no-client-id' | 'connecting' | 'connected' | 'discord-not-running'
 */
class DiscordPresence {
  constructor(opts = {}) {
    this.clientId = '';
    this.pid = opts.pid || process.pid;
    this.minIntervalMs = opts.minIntervalMs != null ? opts.minIntervalMs : 15000;
    this.reconnectMs = opts.reconnectMs != null ? opts.reconnectMs : 15000;
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    this.status = 'no-client-id';
    this.socket = null;
    this.ready = false;
    this.decoder = new PacketDecoder();
    this.lastSentAt = 0;
    this.pendingActivity = undefined; // undefined = nothing queued, null = clear
    this.lastActivityJson = undefined;
    this.flushTimer = null;
    this.reconnectTimer = null;
    this.destroyed = false;
    this._now = opts.now || (() => Date.now());
  }

  setStatus(s) {
    if (this.status !== s) { this.status = s; this.onStatus(s); }
  }

  setClientId(id) {
    const clean = String(id || '').trim();
    if (clean === this.clientId) return;
    this.clientId = clean;
    this.teardownSocket();
    this.lastActivityJson = undefined;
    if (!clean) { this.setStatus('no-client-id'); return; }
    this.connect();
  }

  connect() {
    if (this.destroyed || !this.clientId || this.socket) return;
    this.setStatus('connecting');
    const paths = ipcPaths();
    let index = 0;
    const tryNext = () => {
      if (this.destroyed || !this.clientId) return;
      if (index >= paths.length) {
        this.setStatus('discord-not-running');
        this.scheduleReconnect();
        return;
      }
      const socket = net.createConnection(paths[index++]);
      let settled = false;
      socket.once('connect', () => {
        settled = true;
        this.socket = socket;
        this.decoder = new PacketDecoder();
        socket.write(encodePacket(OPCODES.HANDSHAKE, handshakePayload(this.clientId)));
      });
      socket.on('data', (chunk) => this.onData(chunk));
      socket.once('error', () => {
        if (!settled) { socket.destroy(); tryNext(); }
        else this.onSocketGone();
      });
      socket.once('close', () => {
        if (settled) this.onSocketGone();
      });
    };
    tryNext();
  }

  onData(chunk) {
    for (const { op, payload } of this.decoder.push(chunk)) {
      if (op === OPCODES.PING) {
        if (this.socket) this.socket.write(encodePacket(OPCODES.PONG, payload || {}));
        continue;
      }
      if (op === OPCODES.FRAME && payload && payload.evt === 'READY') {
        this.ready = true;
        this.setStatus('connected');
        this.lastActivityJson = undefined; // force resend after (re)connect
        this.flush(true);
      }
      if (op === OPCODES.CLOSE) this.onSocketGone();
    }
  }

  onSocketGone() {
    const had = !!this.socket;
    this.teardownSocket();
    if (this.destroyed || !this.clientId) return;
    if (had) this.setStatus('discord-not-running');
    this.scheduleReconnect();
  }

  teardownSocket() {
    if (this.socket) { try { this.socket.destroy(); } catch { /* noop */ } }
    this.socket = null;
    this.ready = false;
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.destroyed) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectMs);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  /** Queue an activity (or null to clear). Throttled to minIntervalMs. */
  update(activity) {
    this.pendingActivity = activity || null;
    this.flush(false);
  }

  flush(force) {
    if (!this.ready || !this.socket || this.pendingActivity === undefined) return;
    const json = JSON.stringify(this.pendingActivity);
    if (!force && json === this.lastActivityJson) { this.pendingActivity = undefined; return; }
    const wait = this.minIntervalMs - (this._now() - this.lastSentAt);
    if (!force && this.lastSentAt > 0 && wait > 0) {
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(false); }, wait);
        if (this.flushTimer.unref) this.flushTimer.unref();
      }
      return;
    }
    // While counting, timestamps.start shifts every second; sending the
    // freshest queued activity is correct, identical details/state aside.
    try {
      this.socket.write(encodePacket(OPCODES.FRAME, setActivityPayload(this.pid, this.pendingActivity)));
    } catch {
      this.onSocketGone();
      return;
    }
    this.lastSentAt = this._now();
    this.lastActivityJson = json;
    this.pendingActivity = undefined;
  }

  destroy() {
    this.destroyed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    // Best-effort clear before closing.
    if (this.ready && this.socket) {
      try {
        this.socket.write(encodePacket(OPCODES.FRAME, setActivityPayload(this.pid, null)));
      } catch { /* noop */ }
    }
    this.teardownSocket();
  }
}

module.exports = {
  OPCODES,
  encodePacket,
  PacketDecoder,
  handshakePayload,
  setActivityPayload,
  buildActivity,
  sanitizeAssetKey,
  DEFAULT_ASSET_KEY,
  LEGACY_DEFAULT_ASSET_KEY,
  resolveDiscordAssetKey,
  DEFAULT_DISCORD_CLIENT_ID,
  resolveDiscordClientId,
  BUILT_IN_LOGO_URL,
  discordAppIconUrl,
  resolveBuiltInLogoUrl,
  ipcPaths,
  DiscordPresence,
};
