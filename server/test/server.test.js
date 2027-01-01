import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { once } from 'events';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import WebSocket from 'ws';
import { startServer } from '../app.js';
import { seedUsers, signIn } from './helpers.js';

const ORIGIN = 'http://localhost:5173';
const redis = { get: async () => null, setex: async () => {}, del: async () => {}, publish: async () => {} };

let dir;
let server;
let providers;
let Cookie;

const start = () => startServer({ dbPath: join(dir, 'test.db'), redis, port: 0, wsPort: 0, saveDelayMs: 10 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'editor-test-'));
  providers = [];
  await seedUsers(join(dir, 'test.db'), ['alice']);
  server = await start();
  Cookie = await signIn(server.port, 'alice');
});

afterEach(async () => {
  providers.forEach((provider) => provider.destroy());
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function restart() {
  providers.forEach((provider) => provider.destroy());
  await server.close();
  server = await start();
}

const api = (path, options = {}) =>
  fetch(`http://127.0.0.1:${server.port}/api/documents${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Cookie, ...options.headers },
  });
const create = async (body = {}) => (await (await api('', { method: 'POST', body: JSON.stringify(body) })).json()).id;

// A WebSocket that sends the cookie as a browser would
const socketClass = (cookie) =>
  class extends WebSocket {
    constructor(url) {
      super(url, { headers: { Cookie: cookie } });
    }
  };
const socket = (docId, options = {}) =>
  new WebSocket(`ws://127.0.0.1:${server.wsPort}/?doc=${docId}`, { headers: { Cookie }, ...options });

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail('Timed out waiting for condition');
}

// disableBc forces all traffic through the server instead of BroadcastChannel
async function connect(docId) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${server.wsPort}`, `?doc=${docId}`, doc, {
    WebSocketPolyfill: socketClass(Cookie),
    disableBc: true,
  });
  providers.push(provider);
  await until(() => provider.synced);
  return { doc, provider, text: () => doc.getText('t').toString() };
}

test('syncs edits between clients through the server', async () => {
  const a = await create();
  const first = await connect(a);
  const second = await connect(a);
  first.doc.getText('t').insert(0, 'hello');
  await until(() => second.text() === 'hello');
});

test('keeps the whole document after a restart', async () => {
  const a = await create();
  const first = await connect(a);
  first.doc.getText('t').insert(0, 'hello');
  await sleep(50);
  first.doc.getText('t').insert(5, ' world');
  await sleep(50);
  await restart();
  const second = await connect(a);
  await until(() => second.text() === 'hello world');
});

test('saves pending edits when the server shuts down', async () => {
  const a = await create();
  const first = await connect(a);
  const second = await connect(a);
  first.doc.getText('t').insert(0, 'unsaved');
  await until(() => second.text() === 'unsaved');
  await restart();
  const third = await connect(a);
  await until(() => third.text() === 'unsaved');
});

test('does not leak awareness to other documents', async () => {
  const a = await create();
  const other = await create();
  const a1 = await connect(a);
  const a2 = await connect(a);
  const b = await connect(other);
  a1.provider.awareness.setLocalStateField('user', { name: 'alice' });
  await until(() => a2.provider.awareness.getStates().get(a1.doc.clientID)?.user);
  assert.equal(b.provider.awareness.getStates().has(a1.doc.clientID), false);
});

test('rejects invalid documents without crashing', async () => {
  const post = (body) => api('', { method: 'POST', body });
  assert.equal((await post(JSON.stringify({ title: { nested: true } }))).status, 400);
  assert.equal((await post('{broken')).status, 400);
  assert.notEqual(await create({ id: '../x' }), '../x');
  assert.equal((await api('')).status, 200);
});

test('blocks other origins', async () => {
  const evil = 'https://evil.example';
  assert.equal((await api('', { headers: { Origin: evil } })).status, 403);
  assert.equal((await api('/a', { method: 'DELETE', headers: { Origin: evil } })).status, 403);
  assert.equal((await api('', { headers: { Origin: ORIGIN } })).status, 200);
  const [error] = await once(socket('a', { origin: evil }), 'error');
  assert.match(error.message, /401/);
});

test('does not create documents from WebSocket connections', async () => {
  const [code] = await once(socket('missing'), 'close');
  assert.equal(code, 4404);
  assert.deepEqual(await (await api('')).json(), []);
});

test('closes oversized frames and stays up', async () => {
  const ws = socket(await create());
  ws.on('error', () => {});
  await once(ws, 'open');
  const closed = once(ws, 'close').catch(() => {});
  ws.send(Buffer.alloc(6 * 1024 * 1024));
  await closed;
  assert.equal((await api('')).status, 200);
});
