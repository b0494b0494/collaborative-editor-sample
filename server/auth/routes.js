import express from 'express';
import { hashPassword, verifyPassword, MAX_PASSWORD_LENGTH } from './passwords.js';
import { NAME_PATTERN } from './accounts.js';

const COOKIE = 'session';
const FREE_ATTEMPTS = 5;
const MAX_DELAY_MS = 15 * 60 * 1000;

export function readToken(cookieHeader = '') {
  for (const part of cookieHeader.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=');
  }
  return null;
}

// Doubles the wait after each failure beyond the free ones, per name and per address
export function createThrottle(now = Date.now) {
  const entries = new Map();
  return {
    // Returns the seconds to wait, or 0 after counting this attempt
    attempt(keys) {
      const wait = Math.max(0, ...keys.map((key) => (entries.get(key)?.until ?? 0) - now()));
      if (wait > 0) return Math.ceil(wait / 1000);
      if (entries.size > 10_000) entries.clear();
      for (const key of keys) {
        const count = (entries.get(key)?.count ?? 0) + 1;
        const delay = count < FREE_ATTEMPTS ? 0 : Math.min(MAX_DELAY_MS, 1000 * 2 ** (count - FREE_ATTEMPTS));
        entries.set(key, { count, until: now() + delay });
      }
      return 0;
    },
    success: (keys) => keys.forEach((key) => entries.delete(key)),
  };
}

export function requireSession(sessions) {
  return (req, res, next) => {
    req.session = sessions.lookup(readToken(req.headers.cookie));
    if (!req.session) return res.status(401).json({ error: 'Sign in required' });
    next();
  };
}

export function createAuthRouter({ db, sessions, onSignOut, cookieSecure = false }) {
  const router = express.Router();
  const selectUser = db.prepare('SELECT id, name, password_hash, disabled FROM users WHERE name = ?');
  const throttle = createThrottle();
  const cookie = { httpOnly: true, sameSite: 'strict', path: '/', secure: cookieSecure };
  // Verified for unknown names so that timing does not reveal which names exist
  const dummyHash = hashPassword('no account has this password');

  router.post('/login', express.json({ limit: '1kb' }), async (req, res, next) => {
    try {
      const { name, password } = req.body ?? {};
      if (typeof name !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ error: 'Invalid request' });
      }
      const known = NAME_PATTERN.test(name);
      const keys = [`address:${req.ip}`, ...(known ? [`name:${name}`] : [])];
      const wait = throttle.attempt(keys);
      if (wait > 0) {
        res.set('Retry-After', String(wait));
        return res.status(429).json({ error: 'Too many attempts. Try again later.' });
      }
      const user = known ? selectUser.get(name) : undefined;
      const short = password.length <= MAX_PASSWORD_LENGTH;
      const correct = await verifyPassword(short ? password : '', user?.password_hash ?? (await dummyHash));
      if (!short || !correct || !user || user.disabled) {
        return res.status(401).json({ error: 'Wrong name or password' });
      }
      throttle.success(keys);
      res.cookie(COOKIE, sessions.create(user.id), { ...cookie, maxAge: sessions.ttlMs });
      res.json({ name: user.name });
    } catch (err) {
      next(err);
    }
  });

  router.use(requireSession(sessions));

  router.get('/me', (req, res) => res.json({ name: req.session.name }));

  router.post('/logout', (req, res) => {
    sessions.revoke(req.session.tokenHash);
    onSignOut(req.session.tokenHash);
    res.clearCookie(COOKIE, cookie);
    res.status(204).end();
  });

  return router;
}
