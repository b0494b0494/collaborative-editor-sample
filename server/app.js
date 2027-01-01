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

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;

const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_INTERNAL_ERROR = 1011;
const CLOSE_TRY_AGAIN_LATER = 1013;
const CLOSE_NOT_FOUND = 4404;

const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TITLE_LENGTH = 200;
const MAX_WS_PAYLOAD = 5 * 1024 * 1024;
const MAX_CONNECTIONS = 200;
const WS_BURST = 500;
const WS_MESSAGES_PER_SECOND = 100;
const API_REQUESTS_PER_MINUTE = 300;

const CACHE_KEY_DOCUMENTS_LIST = 'documents:list';
const CACHE_KEY_DOCUMENT_META = (docId) => `document:meta:${docId}`;
const CACHE_TTL = 300; // 5 minutes

export async function startServer({
  dbPath,
  redis,
  port = 3001,
  wsPort = 1234,
  host = '127.0.0.1',
  allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'],
  saveDelayMs = 500,
  assistant = {},
}) {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content BLOB,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const selectMeta = db.prepare('SELECT id, title, created_at, updated_at FROM documents WHERE id = ?');
  const selectList = db.prepare('SELECT id, title, created_at, updated_at FROM documents ORDER BY updated_at DESC');
  const selectContent = db.prepare('SELECT content FROM documents WHERE id = ?');
  const insertDocument = db.prepare('INSERT OR IGNORE INTO documents (id, title) VALUES (?, ?)');
  const updateContent = db.prepare('UPDATE documents SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const deleteDocument = db.prepare('DELETE FROM documents WHERE id = ?');

  // Documents that currently have at least one connected client
  const rooms = new Map();

  // Redis is only a cache, so failures must never break a request
  async function fromCache(key) {
    try {
      const cached = await redis.get(key);
      return cached ? JSON.parse(cached) : null;
    } catch (err) {
      console.error('Error reading cache:', err.message);
      return null;
    }
  }

  async function toCache(key, value) {
    try {
      await redis.setex(key, CACHE_TTL, JSON.stringify(value));
    } catch (err) {
      console.error('Error writing cache:', err.message);
    }
  }

  async function invalidateDocumentCache(docId) {
    try {
      await redis.del(CACHE_KEY_DOCUMENTS_LIST);
      await redis.del(CACHE_KEY_DOCUMENT_META(docId));
    } catch (err) {
      console.error('Error invalidating cache:', err.message);
    }
  }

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
    invalidateDocumentCache(docId)
      .then(() => redis.publish('document:updates', JSON.stringify({ docId, timestamp: Date.now() })))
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

  const app = express();
  app.disable('x-powered-by');

  // Reject browser requests from other sites before they reach any handler
  app.use((req, res, next) => {
    const { origin } = req.headers;
    if (origin && !allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    next();
  });
  app.use(cors({ origin: allowedOrigins }));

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
  // Mounted before the small global body limit because it accepts whole documents
  app.use('/api/assistant', createAssistantRouter(assistant));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/documents', async (req, res, next) => {
    try {
      const cached = await fromCache(CACHE_KEY_DOCUMENTS_LIST);
      if (cached) return res.json(cached);
      const documents = selectList.all();
      await toCache(CACHE_KEY_DOCUMENTS_LIST, documents);
      res.json(documents);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/documents/:id', async (req, res, next) => {
    try {
      const { id } = req.params;
      const cached = await fromCache(CACHE_KEY_DOCUMENT_META(id));
      if (cached) return res.json(cached);
      const row = selectMeta.get(id);
      if (!row) return res.status(404).json({ error: 'Document not found' });
      await toCache(CACHE_KEY_DOCUMENT_META(id), row);
      res.json(row);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/documents', async (req, res, next) => {
    try {
      const { id = `doc-${randomUUID()}`, title = 'New Document' } = req.body ?? {};
      if (typeof id !== 'string' || !DOC_ID_PATTERN.test(id)) {
        return res.status(400).json({ error: 'Invalid document id' });
      }
      if (typeof title !== 'string' || title.length > MAX_TITLE_LENGTH) {
        return res.status(400).json({ error: 'Invalid title' });
      }
      if (insertDocument.run(id, title || 'New Document').changes === 0) {
        return res.status(409).json({ error: 'Document already exists' });
      }
      await invalidateDocumentCache(id);
      res.json(selectMeta.get(id));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/documents/:id', async (req, res, next) => {
    try {
      const { id } = req.params;
      deleteDocument.run(id);
      const room = rooms.get(id);
      if (room) {
        for (const ws of room.conns.keys()) ws.close(CLOSE_NOT_FOUND, 'Document deleted');
        closeRoom(id, room);
      }
      await invalidateDocumentCache(id);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  });

  // Never send stack traces or internal messages to clients
  app.use((err, req, res, next) => {
    console.error('Request failed:', err.message);
    const status = err.status ?? 500;
    res.status(status).json({ error: status < 500 ? 'Bad request' : 'Internal server error' });
  });

  const wss = new WebSocketServer({
    port: wsPort,
    host,
    maxPayload: MAX_WS_PAYLOAD,
    // Browsers always send Origin, which blocks cross-site WebSocket hijacking
    verifyClient: ({ origin }) => !origin || allowedOrigins.includes(origin),
  });

  function handleMessage(ws, room, data) {
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
      if (encoding.length(encoder) > 1) send(ws, encoder);
    } else if (messageType === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws);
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
      room = rooms.get(docId);
      if (!room) {
        const row = docId && selectContent.get(docId);
        if (!row) return ws.close(CLOSE_NOT_FOUND, 'Document not found');
        room = createRoom(docId, row.content);
      }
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
      if (rooms.get(docId) !== room) return;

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

  const httpServer = app.listen(port, host);
  await Promise.all([once(httpServer, 'listening'), once(wss, 'listening')]);

  async function close() {
    clearInterval(hitsTimer);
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
