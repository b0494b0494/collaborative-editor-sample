import { createHash, randomBytes } from 'crypto';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const digest = (token) => createHash('sha256').update(token).digest('hex');

export function createSessions(db, { ttlMs = SESSION_TTL_MS, now = Date.now } = {}) {
  const insert = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const select = db.prepare(`
    SELECT users.id AS userId, users.name AS name, sessions.token_hash AS tokenHash
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.disabled = 0
  `);
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const removeOthers = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?');
  const purge = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  return {
    ttlMs,
    // Only the digest is stored, so a copy of the database cannot be used to sign in
    create(userId) {
      purge.run(now());
      const token = randomBytes(32).toString('base64url');
      insert.run(digest(token), userId, now() + ttlMs);
      return token;
    },
    lookup: (token) => (token ? (select.get(digest(token), now()) ?? null) : null),
    isValid: (tokenHash) => Boolean(select.get(tokenHash, now())),
    revoke: (tokenHash) => remove.run(tokenHash),
    revokeOthers: (userId, keepTokenHash) => removeOthers.run(userId, keepTokenHash),
  };
}
