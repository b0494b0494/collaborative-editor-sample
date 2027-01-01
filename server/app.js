import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import Database from 'better-sqlite3';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { randomUUID } from 'crypto';
import { once } from 'events';
import { createAssistantRouter } from './assistant/route.js';
import { migrate } from './auth/schema.js';
import { createSessions } from './auth/sessions.js';
import { createAccess } from './auth/access.js';
import { createAuthRouter, requireSession, readToken } from './auth/routes.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;

const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_INTERNAL_ERROR = 1011;
const CLOSE_TRY_AGAIN_LATER = 1013;
const CLOSE_NOT_FOUND = 4404;
const CLOSE_SIGNED_OUT = 4401;

const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TITLE_LENGTH = 200;
const MAX_WS_PAYLOAD = 5 * 1024 * 1024;
const MAX_CONNECTIONS = 200;
const WS_BURST = 500;
const WS_MESSAGES_PER_SECOND = 100;
const API_REQUESTS_PER_MINUTE = 300;

export async function startServer({
  dbPath,
  redis,
  port = 3001,
  wsPort = 1234,
  host = '127.0.0.1',
  allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'],
  saveDelayMs = 500,
  assistant = {},
  recheckMs = 5000,
  cookieSecure = false,
  trustProxy = false,
}) {
  // A forwarded address can be believed only when nothing but a local proxy can connect
  if (trustProxy && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('TRUST_PROXY needs HOST to be a loopback address');
  }
  const db = new Database(dbPath);
  migrate(db);
  const sessions = createSessions(db);
  const roleFor = createAccess(db);

  const selectMeta = db.prepare('SELECT id, title, created_at, updated_at FROM documents WHERE id = ?');
  const selectList = db.prepare(`
    SELECT id, title, created_at, updated_at,
      CASE WHEN owner_id = @userId THEN 'owner' ELSE 'collaborator' END AS role
    FROM documents
    WHERE owner_id = @userId OR id IN (SELECT document_id FROM shares WHERE user_id = @userId)
    ORDER BY updated_at DESC
  `);
  const selectContent = db.prepare('SELECT content FROM documents WHERE id = ?');
  const insertDocument = db.prepare('INSERT INTO documents (id, title, owner_id) VALUES (?, ?, ?)');
  const updateContent = db.prepare('UPDATE documents SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const deleteDocument = db.prepare('DELETE FROM documents WHERE id = ?');
  const deleteShares = db.prepare('DELETE FROM shares WHERE document_id = ?');
  const selectUserByName = db.prepare('SELECT id, name FROM users WHERE name = ?');
  const selectShares = db.prepare(
    'SELECT users.name FROM shares JOIN users ON users.id = shares.user_id WHERE document_id = ? ORDER BY users.name',
  );
  const insertShare = db.prepare('INSERT OR IGNORE INTO shares (document_id, user_id) VALUES (?, ?)');
  const deleteShare = db.prepare('DELETE FROM shares WHERE document_id = ? AND user_id = ?');

  // Documents that currently have at least one connected client
  const rooms = new Map();

  // Persist the whole document state, not only the latest incremental update
  function save(docId, room) {
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
    if (!room.dirty) return;
    try {
      updateContent.run(Buffer.from(Y.encodeStateAsUpdate(room.doc)), docId);
      room.dirty = false;
    } catch (err) {
      console.error('Error saving document:', err);
      return;
    }
    Promise.resolve(redis.publish('document:updates', JSON.stringify({ docId, timestamp: Date.now() })))
      .catch((err) => console.error('Error publishing update:', err.message));
  }

  function send(ws, encoder) {
    if (ws.readyState === ws.OPEN) ws.send(encoding.toUint8Array(encoder));
  }

  function awarenessMessage(awareness, clients) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clients));
    return encoder;
  }

  function createRoom(docId, content) {
    const doc = new Y.Doc();
    if (content) Y.applyUpdate(doc, content);

    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);
    const room = { doc, awareness, conns: new Map(), dirty: false, saveTimer: null };

    doc.on('update', (update, origin) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      for (const ws of room.conns.keys()) {
        if (ws !== origin) send(ws, encoder);
      }
      room.dirty = true;
      // Debounce so that fast typing does not write to disk on every keystroke
      room.saveTimer ??= setTimeout(() => save(docId, room), saveDelayMs);
    });

    // Awareness (cursors, user names) stays inside its own document
    awareness.on('update', ({ added, updated, removed }, origin) => {
      const controlled = room.conns.get(origin);
      if (controlled) {
        added.forEach((id) => controlled.add(id));
        removed.forEach((id) => controlled.delete(id));
      }
      const encoder = awarenessMessage(awareness, [...added, ...updated, ...removed]);
      for (const ws of room.conns.keys()) send(ws, encoder);
    });

    rooms.set(docId, room);
    return room;
  }

  function closeRoom(docId, room) {
    clearTimeout(room.saveTimer);
    rooms.delete(docId);
    room.doc.destroy();
  }

  // Filled in once the WebSocket server exists
  let wss;
  function disconnect(matches, code, reason) {
    for (const ws of wss.clients) {
      if (matches(ws)) ws.close(code, reason);
    }
  }

  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 'loopback');

  // Reject browser requests from other sites before they reach any handler
  app.use((req, res, next) => {
    const { origin } = req.headers;
    if (origin && !allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    next();
  });
  app.use(cors({ origin: allowedOrigins, credentials: true }));

  const hits = new Map();
  const hitsTimer = setInterval(() => hits.clear(), 60_000);
  app.use((req, res, next) => {
    const count = (hits.get(req.ip) ?? 0) + 1;
    hits.set(req.ip, count);
    if (count > API_REQUESTS_PER_MINUTE) {
      return res.status(429).json({ error: 'Too many requests' });
    }
    next();
  });
  const signedIn = requireSession(sessions, cookieSecure);
  const onSignOut = (tokenHash) =>
    disconnect((ws) => ws.session?.tokenHash === tokenHash, CLOSE_SIGNED_OUT, 'Signed out');
  const onPasswordChange = (userId, keepTokenHash) =>
    disconnect(
      (ws) => ws.session?.userId === userId && ws.session.tokenHash !== keepTokenHash,
      CLOSE_SIGNED_OUT,
      'Password changed',
    );
  app.use('/api/auth', createAuthRouter({ db, sessions, onSignOut, onPasswordChange, cookieSecure }));
  // Mounted before the small global body limit because it accepts whole documents
  app.use('/api/assistant', signedIn, createAssistantRouter(assistant));
  app.use('/api/documents', signedIn);
  app.use(express.json({ limit: '16kb' }));

  // A document the user cannot access is reported exactly like a missing one
  function withRole(...allowed) {
    return (req, res, next) => {
      const role = roleFor(req.session.userId, req.params.id);
      if (!role) return res.status(404).json({ error: 'Document not found' });
      if (!allowed.includes(role)) return res.status(403).json({ error: 'Only the owner can do this' });
      req.role = role;
      next();
    };
  }
  const anyone = withRole('owner', 'collaborator');
  const ownerOnly = withRole('owner');

  app.get('/api/documents', (req, res) => res.json(selectList.all({ userId: req.session.userId })));

  app.get('/api/documents/:id', anyone, (req, res) => res.json({ ...selectMeta.get(req.params.id), role: req.role }));

  app.post('/api/documents', (req, res) => {
    const { title = 'New Document' } = req.body ?? {};
    if (typeof title !== 'string' || title.length > MAX_TITLE_LENGTH) {
      return res.status(400).json({ error: 'Invalid title' });
    }
    const id = `doc-${randomUUID()}`;
    insertDocument.run(id, title || 'New Document', req.session.userId);
    res.json({ ...selectMeta.get(id), role: 'owner' });
  });

  app.delete('/api/documents/:id', ownerOnly, (req, res) => {
    const { id } = req.params;
    deleteDocument.run(id);
    deleteShares.run(id);
    const room = rooms.get(id);
    if (room) {
      for (const ws of room.conns.keys()) ws.close(CLOSE_NOT_FOUND, 'Document deleted');
      closeRoom(id, room);
    }
    res.json({ success: true });
  });

  const shareNames = (docId) => selectShares.all(docId).map((row) => row.name);

  app.get('/api/documents/:id/shares', ownerOnly, (req, res) => res.json(shareNames(req.params.id)));

  app.post('/api/documents/:id/shares', ownerOnly, (req, res) => {
    const { name } = req.body ?? {};
    const user = typeof name === 'string' ? selectUserByName.get(name) : undefined;
    if (!user) return res.status(404).json({ error: 'No such user' });
    if (user.id === req.session.userId) return res.status(400).json({ error: 'You already own this document' });
    insertShare.run(req.params.id, user.id);
    res.json(shareNames(req.params.id));
  });

  app.delete('/api/documents/:id/shares/:name', ownerOnly, (req, res) => {
    const { id, name } = req.params;
    const user = selectUserByName.get(name);
    if (user) {
      deleteShare.run(id, user.id);
      disconnect((ws) => ws.docId === id && ws.session.userId === user.id, CLOSE_NOT_FOUND, 'Access removed');
    }
    res.json(shareNames(id));
  });

  // Never send stack traces or internal messages to clients
  app.use((err, req, res, next) => {
    console.error('Request failed:', err.message);
    const status = err.status ?? 500;
    res.status(status).json({ error: status < 500 ? 'Bad request' : 'Internal server error' });
  });

  wss = new WebSocketServer({
    port: wsPort,
    host,
    maxPayload: MAX_WS_PAYLOAD,
    // Browsers always send Origin, which blocks cross-site WebSocket hijacking
    verifyClient: ({ origin, req }) =>
      (!origin || allowedOrigins.includes(origin)) && Boolean(sessions.lookup(readToken(req.headers.cookie, cookieSecure))),
  });

  // Drops awareness entries that claim another account's name or another connection's client
  function ownAwareness(ws, room, update) {
    const decoder = decoding.createDecoder(update);
    const count = decoding.readVarUint(decoder);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const clientId = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const json = decoding.readVarString(decoder);
      const user = JSON.parse(json)?.user;
      if (user !== undefined && user?.name !== ws.session.name) continue;
      if ([...room.conns].some(([other, ids]) => other !== ws && ids.has(clientId))) continue;
      entries.push([clientId, clock, json]);
    }
    if (entries.length === 0) return null;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, entries.length);
    for (const [clientId, clock, json] of entries) {
      encoding.writeVarUint(encoder, clientId);
      encoding.writeVarUint(encoder, clock);
      encoding.writeVarString(encoder, json);
    }
    return encoding.toUint8Array(encoder);
  }

  function handleMessage(ws, room, data) {
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
      if (encoding.length(encoder) > 1) send(ws, encoder);
    } else if (messageType === MESSAGE_AWARENESS) {
      const update = ownAwareness(ws, room, decoding.readVarUint8Array(decoder));
      if (update) awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
    } else if (messageType === MESSAGE_QUERY_AWARENESS) {
      send(ws, awarenessMessage(room.awareness, [...room.awareness.getStates().keys()]));
    }
  }

  wss.on('connection', (ws, req) => {
    // Without a listener, an oversized or malformed frame would crash the process
    ws.on('error', (err) => console.error('WebSocket error:', err.message));

    if (wss.clients.size > MAX_CONNECTIONS) {
      return ws.close(CLOSE_TRY_AGAIN_LATER, 'Too many connections');
    }

    let docId;
    let room;
    try {
      // The Host header is client-controlled, so it is not used to parse the URL
      docId = new URL(req.url, 'http://localhost').searchParams.get('doc');
      ws.session = sessions.lookup(readToken(req.headers.cookie, cookieSecure));
      if (!ws.session) return ws.close(CLOSE_SIGNED_OUT, 'Signed out');
      if (!docId || !roleFor(ws.session.userId, docId)) return ws.close(CLOSE_NOT_FOUND, 'Document not found');
      ws.docId = docId;
      room = rooms.get(docId) ?? createRoom(docId, selectContent.get(docId).content);
    } catch (err) {
      console.error('Failed to open document:', err.message);
      return ws.close(CLOSE_INTERNAL_ERROR, 'Failed to open document');
    }

    room.conns.set(ws, new Set());

    let tokens = WS_BURST;
    let last = Date.now();

    ws.on('message', (data) => {
      const now = Date.now();
      tokens = Math.min(WS_BURST, tokens + ((now - last) / 1000) * WS_MESSAGES_PER_SECOND) - 1;
      last = now;
      if (tokens < 0) return ws.close(CLOSE_POLICY_VIOLATION, 'Rate limit exceeded');
      // A connection being closed may still deliver frames, which must not be applied
      if (ws.readyState !== ws.OPEN || rooms.get(docId) !== room) return;

      try {
        handleMessage(ws, room, data);
      } catch (err) {
        console.error('Error handling message:', err.message);
        ws.close(CLOSE_UNSUPPORTED_DATA, 'Invalid message');
      }
    });

    ws.on('close', () => {
      if (rooms.get(docId) !== room) return;
      const controlled = [...room.conns.get(ws)];
      room.conns.delete(ws);
      awarenessProtocol.removeAwarenessStates(room.awareness, controlled, null);
      // Free memory once nobody is editing
      if (room.conns.size === 0) {
        save(docId, room);
        closeRoom(docId, room);
      }
    });

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, room.doc);
    send(ws, encoder);

    const clients = [...room.awareness.getStates().keys()];
    if (clients.length > 0) send(ws, awarenessMessage(room.awareness, clients));
  });

  // The operator command runs in another process, and sessions expire, so check again regularly
  const recheckTimer = setInterval(() => {
    disconnect((ws) => ws.session && !sessions.isValid(ws.session.tokenHash), CLOSE_SIGNED_OUT, 'Signed out');
    disconnect((ws) => ws.docId && !roleFor(ws.session.userId, ws.docId), CLOSE_NOT_FOUND, 'Access removed');
  }, recheckMs);

  const httpServer = app.listen(port, host);
  await Promise.all([once(httpServer, 'listening'), once(wss, 'listening')]);

  async function close() {
    clearInterval(hitsTimer);
    clearInterval(recheckTimer);
    for (const [docId, room] of rooms) {
      save(docId, room);
      closeRoom(docId, room);
    }
    for (const ws of wss.clients) ws.terminate();
    httpServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => wss.close(resolve)),
      new Promise((resolve) => httpServer.close(resolve)),
    ]);
    db.close();
  }

  return { port: httpServer.address().port, wsPort: wss.address().port, close };
}
