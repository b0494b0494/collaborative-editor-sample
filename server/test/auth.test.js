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
import { createThrottle, loginCounters, readToken } from '../auth/routes.js';
import { resolveHost } from '../host.js';
import { problems, serverSettings, permissionArgs } from '../../deploy/lan.js';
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
});

test('counts failures per pair, address and name', () => {
  let time = 0;
  const throttle = createThrottle(() => time);
  const fail = (address, name) => throttle.attempt(loginCounters(address, name));

  // One device guessing one name does not lock that name out elsewhere
  for (let i = 0; i < 5; i++) assert.equal(fail('a', 'alice'), 0);
  assert.equal(fail('a', 'alice'), 1);
  assert.equal(fail('b', 'alice'), 0);

  // One device trying many names runs out of its own budget
  for (let i = 0; i < 20; i++) assert.equal(fail('c', `user${i}`), 0);
  assert.equal(fail('c', 'another'), 1);

  // Many devices guessing one name are slowed, but never for more than 30 seconds
  for (let i = 0; i < 40; i++) {
    fail(`device${i}`, 'carol');
    time += 30_000;
  }
  assert.equal(fail('last', 'carol'), 0);
  assert.equal(fail('newest', 'carol'), 30);

  // Idle counters are forgotten
  time += 60 * 60 * 1000;
  assert.equal(fail('a', 'alice'), 0);
});

test('keeps the address budget after a success', () => {
  const throttle = createThrottle(() => 0);
  const own = loginCounters('a', 'mallory');
  for (let i = 0; i < 19; i++) assert.equal(throttle.attempt(loginCounters('a', `user${i}`)), 0);
  for (let i = 0; i < 3; i++) {
    assert.equal(throttle.attempt(own), 0);
    throttle.success(own);
  }
  assert.equal(throttle.attempt(loginCounters('a', 'victim')), 0);
  assert.equal(throttle.attempt(loginCounters('a', 'victim')), 1);
});

test('lets a user change their password and ends their other sessions', async () => {
  const id = await createDocument('alice');
  const here = cookies.alice;
  const elsewhere = await signIn(server.port, 'alice');
  cookies.alice = elsewhere;
  const socket = await open('alice', id);
  cookies.alice = here;
  const change = (current, next) => request('alice', 'POST', '/auth/password', { current, next });
  assert.equal((await change('not the password', 'a-brand-new-password')).status, 403);
  assert.equal((await change(PASSWORD, 'short')).status, 400);
  assert.equal((await change(PASSWORD, 'a-brand-new-password')).status, 204);
  assert.equal(await socket.closed, 4401);
  assert.equal(await status('alice', 'GET', '/auth/me'), 200);
  cookies.alice = elsewhere;
  assert.equal(await status('alice', 'GET', '/auth/me'), 401);
  assert.equal((await login(server.port, 'alice')).status, 401);
  assert.equal((await login(server.port, 'alice', 'a-brand-new-password')).status, 200);
});

test('records sign-ins without passwords or unknown names', async () => {
  await login(server.port, 'alice', 'a-wrong-secret-value');
  await login(server.port, 'typed-password-here', 'whatever-it-was');
  const listed = command(['events']).stdout;
  assert.match(listed, /success +alice/);
  assert.match(listed, /failure +alice/);
  assert.match(listed, /failure +\(unknown\)/);
  assert.doesNotMatch(listed, /a-wrong-secret-value|typed-password-here|whatever-it-was|test-only-password/);
});

test('ends every session on request', async () => {
  const socket = await open('alice', await createDocument('alice'));
  assert.equal(command(['logout-all']).status, 0);
  assert.equal(await socket.closed, 4401);
  assert.equal(await status('bob', 'GET', '/auth/me'), 401);
});

test('uses a host-only cookie and forwarded addresses only behind a local proxy', async () => {
  assert.equal(readToken('session=a; __Host-session=b', true), 'b');
  assert.equal(readToken('session=a', true), null);
  const options = { dbPath: join(dir, 'database.db'), redis, port: 0, wsPort: 0, trustProxy: true };
  await assert.rejects(startServer({ ...options, host: '0.0.0.0' }), /loopback/);

  const proxied = await startServer({ ...options, cookieSecure: true });
  const from = (address, password) =>
    fetch(`http://127.0.0.1:${proxied.port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
      body: JSON.stringify({ name: 'alice', password }),
    });
  for (let i = 0; i < 5; i++) await from('10.0.0.1', 'not the password');
  assert.equal((await from('10.0.0.1', PASSWORD)).status, 429);
  const other = await from('10.0.0.2', PASSWORD);
  assert.equal(other.status, 200);
  assert.match(other.headers.get('set-cookie'), /^__Host-session=[^;]+;.*Path=\/;.*HttpOnly; Secure; SameSite=Strict/);
  await proxied.close();
});

test('refuses to start LAN mode without what it needs', () => {
  const all = () => true;
  // Off unless allowed, even when everything else is set
  for (const value of [undefined, 'false', '1']) {
    assert.match(problems({ ALLOW_LAN: value, LAN_HOST: 'my-mac.local' }, all)[0], /LAN access is off/);
  }
  assert.equal(problems({ ALLOW_LAN: 'true', LAN_HOST: 'my-mac.local' }, all).length, 0);
  assert.equal(problems({ ALLOW_LAN: 'true', LAN_HOST: '192.168.1.5' }, all).length, 0);
  for (const host of [undefined, 'localhost', '127.0.0.1', '0.0.0.0', 'a b', 'x;rm -rf /', 'https://x']) {
    assert.equal(problems({ ALLOW_LAN: 'true', LAN_HOST: host }, all).length, 1, String(host));
  }
  assert.equal(problems({ ALLOW_LAN: 'true', LAN_HOST: 'my-mac.local' }, () => false).length, 1);
  assert.equal(problems({ ALLOW_LAN: 'true', LAN_HOST: 'my-mac.local', LAN_VM: 'true' }, () => false).length, 2);
  assert.equal(serverSettings('my-mac.local').HOST, '127.0.0.1');
  assert.equal(serverSettings('my-mac.local').COOKIE_SECURE, 'true');
});

test('listens beyond this computer only inside a container', () => {
  assert.equal(resolveHost(undefined, false), '127.0.0.1');
  assert.equal(resolveHost('localhost', false), 'localhost');
  for (const host of ['0.0.0.0', '::', '192.168.1.5']) assert.throws(() => resolveHost(host, false), /without HTTPS/, host);
  assert.equal(resolveHost('0.0.0.0', true), '0.0.0.0');
});

test('limits the LAN server to its code and data', () => {
  const serverDir = fileURLToPath(new URL('..', import.meta.url));
  const script = `
    const { readFileSync, writeFileSync } = require('fs');
    const denied = (fn) => { try { fn(); return false; } catch (err) { return err.code === 'ERR_ACCESS_DENIED'; } };
    console.log(JSON.stringify([
      denied(() => readFileSync(${JSON.stringify(join(serverDir, '..', 'README.md'))})),
      denied(() => writeFileSync(${JSON.stringify(join(serverDir, 'app.js.new'))}, '')),
      denied(() => require('child_process').spawnSync('true')),
      denied(() => writeFileSync(${JSON.stringify(join(dir, 'ok'))}, '')),
    ]));`;
  const result = spawnSync(process.execPath, [...permissionArgs(serverDir, dir), '-e', script], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result.stdout), [true, true, true, false], result.stderr);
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
