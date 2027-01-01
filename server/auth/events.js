const MAX_ROWS = 10_000;

// Sign-in records. Only names of existing accounts are stored, because people
// sometimes type a password into the name field.
export function createEvents(db) {
  const known = db.prepare('SELECT 1 FROM users WHERE name = ?');
  const insert = db.prepare('INSERT INTO auth_events (at, name, address, kind) VALUES (?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM auth_events WHERE id <= (SELECT MAX(id) FROM auth_events) - ?');

  return (kind, name, address) => {
    const stored = typeof name === 'string' && known.get(name) ? name : '(unknown)';
    insert.run(new Date().toISOString(), stored, String(address), kind);
    trim.run(MAX_ROWS);
  };
}

export const listEvents = (db, limit = 100) =>
  db.prepare('SELECT at, name, address, kind FROM auth_events ORDER BY id DESC LIMIT ?').all(limit).reverse();
