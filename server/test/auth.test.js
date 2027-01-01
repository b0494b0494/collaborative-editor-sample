import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import { join } from 'path';
import { once } from 'events';
import Database from 'better-sqlite3';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { startServer } from '../app.js';
import { migrate } from '../auth/schema.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { createSessions } from '../auth/sessions.js';
import { createThrottle } from '../auth/routes.js';
import { seedUsers, signIn, login, PASSWORD } from './helpers.js';

const redis = { publish: async () => {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let dir;
let server;
let sockets;
let providers;
const cookies = {};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'auth-test-'));
  sockets = [];
  providers = [];
  await seedUsers(join(dir, 'database.db'), ['alice', 'bob', 'carol']);
  server = await startServer({ dbPath: join(dir, 'database.db'), redis, port: 0, wsPort: 0, recheckMs: 50 });
  for (const name of ['alice', 'bob', 'carol']) cookies[name] = await signIn(server.port, name);
});

afterEach(async () => {
  providers.forEach((provider) => provider.destroy());
  sockets.forEach((ws) => ws.terminate());
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const request = (user, method, path, body) =>
  fetch(`http://127.0.0.1:${server.port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user && { Cookie: cookies[user] }) },
    body: body && JSON.stringify(body),
  });
const status = async (...args) => (await request(...args)).status;
const createDocument = async (user) => (await (await request(user, 'POST', '/documents', {})).json()).id;

async function open(user, docId) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.wsPort}/?doc=${docId}`, { headers: { Cookie: cookies[user] } });
  sockets.push(ws);
  ws.closed = once(ws, 'close').then(([code]) => code);
  await once(ws, 'message');
  return ws;
}

const command = (args, input) =>
  spawnSync(process.execPath, [fileURLToPath(new URL('../users.js', import.meta.url)), ...args], {
    input,
    env: { ...process.env, DB_DIR: dir },
    encoding: 'utf8',
  });

test('refuses visitors everywhere', async () => {
  const id = await createDocument('alice');
  for (const [method, path] of [
    ['GET', '/documents'],
    ['POST', '/documents'],
    ['GET', `/documents/${id}`],
    ['DELETE', `/documents/${id}`],
    ['GET', `/documents/${id}/shares`],
    ['GET', '/assistant'],
    ['POST', '/assistant/proposals'],
    ['GET', '/auth/me'],
  ]) {
    assert.equal(await status(null, method, path), 401, `${method} ${path}`);
  }
  const ws = new WebSocket(`ws://127.0.0.1:${server.wsPort}/?doc=${id}`);
  const [error] = await once(ws, 'error');
  assert.match(error.message, /401/);
});

test('hides documents from strangers and limits collaborators', async () => {
  const id = await createDocument('alice');
  assert.equal(await status('bob', 'GET', `/documents/${id}`), 404);
  assert.equal(await status('bob', 'DELETE', `/documents/${id}`), 404);
  assert.equal(await status('bob', 'POST', `/documents/${id}/shares`, { name: 'bob' }), 404);
  assert.deepEqual(await (await request('bob', 'GET', '/documents')).json(), []);
  const ws = new WebSocket(`ws://127.0.0.1:${server.wsPort}/?doc=${id}`, { headers: { Cookie: cookies.bob } });
  assert.equal((await once(ws, 'close'))[0], 4404);

  assert.equal(await status('alice', 'POST', `/documents/${id}/shares`, { name: 'nobody' }), 404);
  assert.equal(await status('alice', 'POST', `/documents/${id}/shares`, { name: 'bob' }), 200);
  assert.equal((await (await request('bob', 'GET', `/documents/${id}`)).json()).role, 'collaborator');
  assert.equal(await status('bob', 'DELETE', `/documents/${id}`), 403);
  assert.equal(await status('bob', 'GET', `/documents/${id}/shares`), 403);
  assert.equal(await status('bob', 'POST', `/documents/${id}/shares`, { name: 'carol' }), 403);
  assert.equal(await status('alice', 'DELETE', `/documents/${id}`), 200);
});

test('disconnects a removed collaborator and a signed-out user at once', async () => {
  const id = await createDocument('alice');
  await request('alice', 'POST', `/documents/${id}/shares`, { name: 'bob' });
  const bob = await open('bob', id);
  await request('alice', 'DELETE', `/documents/${id}/shares/bob`);
  assert.equal(await bob.closed, 4404);
  assert.equal(await status('bob', 'GET', `/documents/${id}`), 404);

  const alice = await open('alice', id);
  assert.equal(await status('alice', 'POST', '/auth/logout'), 204);
  assert.equal(await alice.closed, 4401);
  assert.equal(await status('alice', 'GET', '/auth/me'), 401);
});

test('disconnects a user the operator disables', async () => {
  const id = await createDocument('alice');
  const alice = await open('alice', id);
  assert.equal(command(['disable', 'alice']).status, 0);
  assert.equal(await alice.closed, 4401);
  assert.equal(await status('alice', 'GET', '/auth/me'), 401);
  assert.equal((await login(server.port, 'alice')).status, 401);
});

test('answers every failed sign-in alike, without a way to register', async () => {
  const wrong = await login(server.port, 'alice', 'not the password');
  const unknown = await login(server.port, 'nobody', 'not the password');
  assert.deepEqual([wrong.status, unknown.status], [401, 401]);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.match((await login(server.port, 'alice')).headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal(await status(null, 'POST', '/auth/register', { name: 'eve', password: PASSWORD }), 401);
});

test('delays repeated failures', async () => {
  for (let i = 0; i < 5; i++) await login(server.port, 'alice', 'not the password');
  const response = await login(server.port, 'alice');
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get('retry-after')) > 0);

  let time = 0;
  const throttle = createThrottle(() => time);
  for (let i = 0; i < 5; i++) assert.equal(throttle.attempt(['k']), 0);
  assert.equal(throttle.attempt(['k']), 1);
  time = 1000;
  assert.equal(throttle.attempt(['k']), 0);
  assert.equal(throttle.attempt(['k']), 2);
});

test('drops cursor names that are not the account name', async () => {
  const id = await createDocument('alice');
  await request('alice', 'POST', `/documents/${id}/shares`, { name: 'bob' });
  const join_ = async (user) => {
    const doc = new Y.Doc();
    const Socket = class extends WebSocket {
      constructor(url) {
        super(url, { headers: { Cookie: cookies[user] } });
      }
    };
    const provider = new WebsocketProvider(`ws://127.0.0.1:${server.wsPort}`, `?doc=${id}`, doc, {
      WebSocketPolyfill: Socket,
      disableBc: true,
    });
    providers.push(provider);
    while (!provider.synced) await sleep(10);
    return { doc, provider };
  };
  const alice = await join_('alice');
  const bob = await join_('bob');
  const seen = () => alice.provider.awareness.getStates().get(bob.doc.clientID)?.user?.name;
  bob.provider.awareness.setLocalStateField('user', { name: 'alice' });
  await sleep(100);
  assert.equal(seen(), undefined);
  bob.provider.awareness.setLocalStateField('user', { name: 'bob' });
  await sleep(100);
  assert.equal(seen(), 'bob');
  assert.equal(bob.provider.wsconnected, true);
});

test('hashes passwords and expires sessions', async () => {
  const stored = await hashPassword(PASSWORD);
  assert.equal(await verifyPassword(PASSWORD, stored), true);
  assert.equal(await verifyPassword('another password', stored), false);
  await assert.rejects(hashPassword('short'));
  await assert.rejects(hashPassword('x'.repeat(129)));

  const db = new Database(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (name, password_hash) VALUES ('alice', '')").run();
  let time = 0;
  const sessions = createSessions(db, { ttlMs: 100, now: () => time });
  const token = sessions.create(1);
  assert.equal(sessions.lookup(token).name, 'alice');
  time = 100;
  assert.equal(sessions.lookup(token), null);
  db.close();
});

test('runs the operator commands without printing passwords', async () => {
  const secret = 'another-test-only-password';
  const added = command(['add', 'dave'], `${secret}\n`);
  assert.equal(added.status, 0, added.stderr);
  assert.equal((await login(server.port, 'dave', secret)).status, 200);
  assert.equal(command(['add', 'dave'], `${secret}\n`).status, 1);
  const changed = command(['passwd', 'dave'], `${secret}-2\n`);
  assert.equal(changed.status, 0);
  assert.equal((await login(server.port, 'dave', `${secret}-2`)).status, 200);
  assert.equal(command(['add', 'erin'], 'short\n').status, 1);
  for (const result of [added, changed]) assert.equal(`${result.stdout}${result.stderr}`.includes(secret), false);
});

test('upgrades an old database without touching documents until they are claimed', () => {
  const old = mkdtempSync(join(tmpdir(), 'old-'));
  const db = new Database(join(old, 'database.db'));
  db.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, content BLOB, created_at DATETIME, updated_at DATETIME)');
  db.prepare("INSERT INTO documents (id, title, content) VALUES ('old', 'Old', ?)").run(Buffer.from([1, 2, 3]));
  migrate(db);
  migrate(db);
  assert.deepEqual(db.prepare('SELECT content, owner_id FROM documents').get(), {
    content: Buffer.from([1, 2, 3]),
    owner_id: null,
  });
  db.close();
  const run = (args, input) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('../users.js', import.meta.url)), ...args], {
      input,
      env: { ...process.env, DB_DIR: old },
      encoding: 'utf8',
    });
  run(['add', 'alice'], `${PASSWORD}\n`);
  assert.match(run(['claim', 'alice']).stdout, /1 document/);
  rmSync(old, { recursive: true, force: true });
});
