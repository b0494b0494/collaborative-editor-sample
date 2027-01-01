import { hashPassword } from './passwords.js';

export const NAME_PATTERN = /^[a-z0-9_-]{2,32}$/;

function findUser(db, name) {
  const user = db.prepare('SELECT id FROM users WHERE name = ?').get(name);
  if (!user) throw new Error(`No such user: ${name}`);
  return user;
}

export async function addUser(db, name, password) {
  if (!NAME_PATTERN.test(name)) throw new Error('A name is 2 to 32 of a-z, 0-9, _ and -');
  if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) throw new Error(`User already exists: ${name}`);
  db.prepare('INSERT INTO users (name, password_hash) VALUES (?, ?)').run(name, await hashPassword(password));
}

// Also re-enables a disabled account
export async function setPassword(db, name, password) {
  const { id } = findUser(db, name);
  db.prepare('UPDATE users SET password_hash = ?, disabled = 0 WHERE id = ?').run(await hashPassword(password), id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
}

export function disableUser(db, name) {
  const { id } = findUser(db, name);
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
}

export const endAllSessions = (db) => db.prepare('DELETE FROM sessions').run().changes;

export function claimDocuments(db, name) {
  const { id } = findUser(db, name);
  return db.prepare('UPDATE documents SET owner_id = ? WHERE owner_id IS NULL').run(id).changes;
}
