'use strict';
/** Integration test: DiscordPresence client vs a fake Discord IPC server. */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cook-discord-'));
process.env.XDG_RUNTIME_DIR = dir;
const { DiscordPresence, OPCODES, encodePacket, PacketDecoder } = require('../lib/discord');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const received = [];
  let serverSocket = null;
  const server = net.createServer((socket) => {
    serverSocket = socket;
    const dec = new PacketDecoder();
    socket.on('data', (chunk) => {
      for (const pkt of dec.push(chunk)) {
        received.push(pkt);
        if (pkt.op === OPCODES.HANDSHAKE) {
          socket.write(encodePacket(OPCODES.FRAME, {
            cmd: 'DISPATCH', evt: 'READY', data: { user: { username: 'fake' } },
          }));
        }
      }
    });
  });
  await new Promise((r) => server.listen(path.join(dir, 'discord-ipc-0'), r));

  const statuses = [];
  const client = new DiscordPresence({
    minIntervalMs: 120,
    reconnectMs: 150,
    onStatus: (s) => statuses.push(s),
  });
  assert.strictEqual(client.status, 'no-client-id');
  client.setClientId('123456789012345678');
  await sleep(250);
  assert.strictEqual(client.status, 'connected');
  const handshake = received.find((p) => p.op === OPCODES.HANDSHAKE);
  assert.ok(handshake, 'handshake sent');
  assert.deepStrictEqual(handshake.payload, { v: 1, client_id: '123456789012345678' });

  // First activity goes out immediately.
  client.update({ details: 'Cooking in Ableton Live 🎧', state: 'Today: 1h 00m locked in' });
  await sleep(60);
  let acts = received.filter((p) => p.payload && p.payload.cmd === 'SET_ACTIVITY');
  assert.strictEqual(acts.length, 1);
  assert.match(acts[0].payload.args.activity.details, /Cooking/);
  assert.strictEqual(typeof acts[0].payload.args.pid, 'number');

  // Rapid second update is throttled, then delivered after the interval.
  client.update({ details: 'In Ableton Live (paused) ⏸', state: 'Session 30m' });
  await sleep(40);
  acts = received.filter((p) => p.payload && p.payload.cmd === 'SET_ACTIVITY');
  assert.strictEqual(acts.length, 1, 'throttled');
  await sleep(250);
  acts = received.filter((p) => p.payload && p.payload.cmd === 'SET_ACTIVITY');
  assert.strictEqual(acts.length, 2, 'delivered after throttle window');
  assert.match(acts[1].payload.args.activity.details, /paused/);

  // Discord "closes": client notices and keeps trying to reconnect.
  serverSocket.destroy();
  server.close();
  await sleep(200);
  assert.strictEqual(client.status, 'discord-not-running');

  // Discord "reopens": reconnect + handshake again.
  const server2 = net.createServer((socket) => {
    const dec = new PacketDecoder();
    socket.on('data', (chunk) => {
      for (const pkt of dec.push(chunk)) {
        if (pkt.op === OPCODES.HANDSHAKE) {
          socket.write(encodePacket(OPCODES.FRAME, { cmd: 'DISPATCH', evt: 'READY', data: {} }));
        }
      }
    });
  });
  await new Promise((r) => server2.listen(path.join(dir, 'discord-ipc-0'), r));
  await sleep(600);
  assert.strictEqual(client.status, 'connected', `statuses: ${statuses.join(',')}`);

  client.destroy();
  server2.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ok - discord client handshake/READY/throttle/reconnect vs fake IPC server');
}

main().then(
  () => process.exit(0),
  (err) => { console.error(err); process.exit(1); },
);
