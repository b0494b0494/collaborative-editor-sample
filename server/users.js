// Operator command: node users.js add|passwd|disable|claim NAME, or logout-all|events
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { migrate } from './auth/schema.js';
import { addUser, setPassword, disableUser, claimDocuments, endAllSessions } from './auth/accounts.js';
import { listEvents } from './auth/events.js';

// The password is never taken from the arguments, which other processes can see
async function readPassword(prompt) {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    let input = '';
    for await (const chunk of stdin) input += chunk;
    return input.split(/\r?\n/)[0];
  }
  stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolve) => {
    let value = '';
    const onData = (data) => {
      for (const char of data) {
        if (char === '\u0003') process.exit(130);
        if (char === '\r' || char === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          stderr.write('\n');
          return resolve(value);
        }
        value = char === '\u007f' ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on('data', onData);
  });
}

async function newPassword() {
  const password = await readPassword('Password (12 characters or more): ');
  if (process.stdin.isTTY && (await readPassword('Repeat the password: ')) !== password) {
    throw new Error('The passwords do not match');
  }
  return password;
}

const [command, name] = process.argv.slice(2);
const commands = {
  add: async (db) => addUser(db, name, await newPassword()).then(() => `Added ${name}`),
  passwd: async (db) => setPassword(db, name, await newPassword()).then(() => `Password changed for ${name}`),
  disable: async (db) => {
    disableUser(db, name);
    return `Disabled ${name}`;
  },
  'logout-all': async (db) => `Ended ${endAllSessions(db)} session(s)`,
  events: async (db) =>
    listEvents(db).map((e) => `${e.at}  ${e.kind.padEnd(16)} ${e.name}  ${e.address}`).join('\n'),
  claim: async (db) => `Gave ${claimDocuments(db, name)} document(s) to ${name}`,
};

const needsName = !['logout-all', 'events'].includes(command);
if (!Object.hasOwn(commands, command) || (needsName && !name)) {
  console.error('Usage: node users.js add|passwd|disable|claim NAME, or logout-all|events');
  process.exit(2);
}

const dir = process.env.DB_DIR || dirname(fileURLToPath(import.meta.url));
const db = new Database(join(dir, 'database.db'));
try {
  migrate(db);
  console.log(await commands[command](db));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
