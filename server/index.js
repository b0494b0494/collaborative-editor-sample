import Redis from 'ioredis';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { startServer } from './app.js';
import { resolveHost } from './host.js';
import { createAssistantConfig } from './assistant/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Redis only carries notifications, so a single server can run without it
let redis = { publish: async () => {}, disconnect: () => {} };
let subscriber = { disconnect: () => {} };
if (process.env.REDIS_ENABLED !== 'false') {
  const redisOptions = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  };

  redis = new Redis({
    ...redisOptions,
    retryStrategy: (times) => Math.min(times * 50, 2000),
    // Fail fast while Redis is down so requests fall back to the database at once
    enableOfflineQueue: false,
  });
  redis.on('connect', () => console.log('Connected to Redis'));
  redis.on('error', (err) => console.error('Redis connection error:', err.message));

  // Subscribe to document updates via Redis pub/sub for cross-instance notifications
  subscriber = new Redis(redisOptions);
  subscriber.on('error', (err) => console.error('Redis subscriber error:', err.message));
  subscriber.subscribe('document:updates').catch((err) => {
    console.error('Error subscribing to Redis channel:', err.message);
  });
  subscriber.on('message', (channel, message) => {
    console.log(`Redis ${channel}: ${message}`);
  });
}

// Off unless the operator opts in
const assistant = process.env.ASSISTANT_ENABLED === 'true' ? createAssistantConfig() : null;
console.log(assistant ? `AI assistant enabled (${assistant.name})` : 'AI assistant disabled');

const server = await startServer({
  assistant: assistant ?? { model: null },
  dbPath: join(process.env.DB_DIR || __dirname, 'database.db'),
  // Set when the app is served over HTTPS
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // Set only behind a proxy on the same machine or VM, see deploy/
  trustProxy: process.env.TRUST_PROXY === 'loopback',
  redis,
  port: Number(process.env.PORT || 3001),
  wsPort: Number(process.env.WS_PORT || 1234),
  // Loopback only, except in a Docker container
  host: resolveHost(process.env.HOST),
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',').map((origin) => origin.trim()),
});

console.log(`API on port ${server.port}, WebSocket on port ${server.wsPort}`);

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  await server.close();
  redis.disconnect();
  subscriber.disconnect();
  process.exit(0);
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
