import express from 'express';
import {
  hashPassword,
  verifyPassword,
  validPassword,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
} from './passwords.js';
import { createEvents } from './events.js';
import { NAME_PATTERN } from './accounts.js';

const MINUTE = 60 * 1000;
const LONG = 15 * MINUTE;
const IDLE = 15 * MINUTE;

// With secure cookies the prefix stops other hosts and plain HTTP from setting it
export const cookieName = (secure) => (secure ? '__Host-session' : 'session');

export function readToken(cookieHeader = '', secure = false) {
  const wanted = cookieName(secure);
  for (const part of cookieHeader.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === wanted) return value.join('=');
  }
  return null;
}

// One device cannot lock an account out elsewhere, yet many devices cannot guess freely
const POLICIES = {
  pair: { free: 5, maxDelay: LONG },
  address: { free: 20, maxDelay: LONG },
  name: { free: 20, maxDelay: 30 * 1000 },
};

export function loginCounters(address, name) {
  return [
    { key: `address:${address}`, ...POLICIES.address },
    ...(name
      ? [
          { key: `pair:${name}@${address}`, ...POLICIES.pair, clearOnSuccess: true },
          { key: `name:${name}`, ...POLICIES.name },
        ]
      : []),
  ];
}

// Doubles the wait after each failure beyond the free ones
export function createThrottle(now = Date.now) {
  const entries = new Map();
  const current = (key) => {
    const entry = entries.get(key);
    return entry && now() - Math.max(entry.last, entry.until) < IDLE ? entry : undefined;
  };
  return {
    // Returns the seconds to wait, or 0 after counting this attempt as a failure
    attempt(counters) {
      const wait = Math.max(0, ...counters.map(({ key }) => (current(key)?.until ?? 0) - now()));
      if (wait > 0) return Math.ceil(wait / 1000);
      if (entries.size > 10_000) entries.clear();
      for (const { key, free, maxDelay } of counters) {
        const count = (current(key)?.count ?? 0) + 1;
        const delay = count < free ? 0 : Math.min(maxDelay, 1000 * 2 ** (count - free));
        entries.set(key, { count, last: now(), until: now() + delay });
      }
      return 0;
    },
    // Takes the counted attempt back. Only the counter for this name and address is cleared,
    // so signing in to one account does not reset the guessing budget for others
    success(counters) {
      for (const { key, free, clearOnSuccess } of counters) {
        const entry = entries.get(key);
        if (clearOnSuccess) entries.delete(key);
        else if (entry) {
          entry.count -= 1;
          if (entry.count < free) entry.until = 0;
        }
      }
    },
  };
}

export function requireSession(sessions, cookieSecure = false) {
  return (req, res, next) => {
    req.session = sessions.lookup(readToken(req.headers.cookie, cookieSecure));
    if (!req.session) return res.status(401).json({ error: 'Sign in required' });
    next();
  };
}

export function createAuthRouter({ db, sessions, onSignOut, onPasswordChange, cookieSecure = false }) {
  const router = express.Router();
  const selectUser = db.prepare('SELECT id, name, password_hash, disabled FROM users WHERE name = ?');
  const updatePassword = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  const record = createEvents(db);
  const throttle = createThrottle();
  const name_ = cookieName(cookieSecure);
  const cookie = { httpOnly: true, sameSite: 'strict', path: '/', secure: cookieSecure };
  // Verified for unknown names so that timing does not reveal which names exist
  const dummyHash = hashPassword('no account has this password');

  // Answers 429 and returns null when the caller has to wait
  function throttled(req, res, name) {
    const counters = loginCounters(req.ip, name);
    const wait = throttle.attempt(counters);
    if (wait === 0) return counters;
    record('throttled', name, req.ip);
    res.set('Retry-After', String(wait));
    res.status(429).json({ error: 'Too many attempts. Try again later.' });
    return null;
  }

  router.post('/login', express.json({ limit: '1kb' }), async (req, res, next) => {
    try {
      const { name, password } = req.body ?? {};
      if (typeof name !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ error: 'Invalid request' });
      }
      const known = NAME_PATTERN.test(name);
      const counters = throttled(req, res, known ? name : null);
      if (!counters) return;
      const user = known ? selectUser.get(name) : undefined;
      const short = password.length <= MAX_PASSWORD_LENGTH;
      const correct = await verifyPassword(short ? password : '', user?.password_hash ?? (await dummyHash));
      if (!short || !correct || !user || user.disabled) {
        record('failure', name, req.ip);
        return res.status(401).json({ error: 'Wrong name or password' });
      }
      throttle.success(counters);
      record('success', name, req.ip);
      res.cookie(name_, sessions.create(user.id), { ...cookie, maxAge: sessions.ttlMs });
      res.json({ name: user.name });
    } catch (err) {
      next(err);
    }
  });

  router.use(requireSession(sessions, cookieSecure));

  router.get('/me', (req, res) => res.json({ name: req.session.name }));

  router.post('/password', express.json({ limit: '1kb' }), async (req, res, next) => {
    try {
      const { current, next: replacement } = req.body ?? {};
      if (typeof current !== 'string' || !validPassword(replacement)) {
        return res.status(400).json({
          error: `The new password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`,
        });
      }
      const { userId, name, tokenHash } = req.session;
      const counters = throttled(req, res, name);
      if (!counters) return;
      const user = selectUser.get(name);
      const correct =
        current.length <= MAX_PASSWORD_LENGTH && (await verifyPassword(current, user.password_hash));
      if (!correct) {
        record('failure', name, req.ip);
        // Not 401, which would tell the client that the session has ended
        return res.status(403).json({ error: 'The current password is wrong' });
      }
      throttle.success(counters);
      updatePassword.run(await hashPassword(replacement), userId);
      sessions.revokeOthers(userId, tokenHash);
      onPasswordChange(userId, tokenHash);
      record('password-changed', name, req.ip);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (req, res) => {
    sessions.revoke(req.session.tokenHash);
    onSignOut(req.session.tokenHash);
    res.clearCookie(name_, cookie);
    res.status(204).end();
  });

  return router;
}
