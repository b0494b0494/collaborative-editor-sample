// Shared setup: accounts are written straight into the database, then sign in over HTTP
import Database from 'better-sqlite3';
import { migrate } from '../auth/schema.js';
import { hashPassword } from '../auth/passwords.js';

export const PASSWORD = 'test-only-password';
let hash;

export async function seedUsers(dbPath, names) {
  hash ??= await hashPassword(PASSWORD);
  const db = new Database(dbPath);
  migrate(db);
  const insert = db.prepare('INSERT OR IGNORE INTO users (name, password_hash) VALUES (?, ?)');
  names.forEach((name) => insert.run(name, hash));
  db.close();
}

export const login = (port, name, password = PASSWORD) =>
  fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password }),
  });

export async function signIn(port, name) {
  const response = await login(port, name);
  if (!response.ok) throw new Error(`Sign-in failed: ${response.status}`);
  return response.headers.get('set-cookie').split(';')[0];
}
