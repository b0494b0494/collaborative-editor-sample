// `npm run lan`: the app runs in a Lima VM, and Caddy on this computer serves it over HTTPS.
// `npm run lan -- backup` copies the database to this computer.
import { spawn, spawnSync } from 'child_process';
import { isIP } from 'net';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const deploy = dirname(fileURLToPath(import.meta.url));
const root = join(deploy, '..');
export const VM = 'collab-editor';

const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

// Returns the reasons not to start. IPv6 addresses are not supported.
export function problems(env, hasCommand) {
  const found = [];
  const host = env.LAN_HOST;
  if (!host) found.push('Set LAN_HOST to the name or address devices will open, for example my-mac.local');
  else if (isIP(host) !== 4 && !HOST_NAME.test(host)) found.push('LAN_HOST must be a plain host name or IPv4 address');
  else if (host === 'localhost' || host.startsWith('127.') || host === '0.0.0.0') {
    found.push('LAN_HOST must be an address that other devices can reach');
  }
  if (!hasCommand('caddy')) found.push('Caddy is not installed: brew install caddy');
  if (!hasCommand('limactl')) found.push('Lima is not installed: brew install lima');
  return found;
}

// Set here, not taken from the shell, so that LAN mode cannot run with weaker protection
export const serverSettings = (host) => [
  'HOST=127.0.0.1',
  'COOKIE_SECURE=true',
  'TRUST_PROXY=loopback',
  `ALLOWED_ORIGINS=https://${host}`,
  'ASSISTANT_ENABLED=false',
  'REDIS_ENABLED=false',
  'DB_DIR="$HOME/data"',
];

const hasCommand = (name) => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name]).status === 0;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, ...options });
  if (result.status !== 0) throw new Error(`Failed: ${command} ${args[0]}`);
}

const inVm = (script, options) => run('limactl', ['shell', '--workdir=/', VM, 'sh', '-c', script], options);

function prepareVm() {
  const exists = spawnSync('limactl', ['list', '--quiet'], { encoding: 'utf8' }).stdout.split('\n').includes(VM);
  run('limactl', exists ? ['start', VM] : ['start', '--tty=false', `--name=${VM}`, join(deploy, 'lima.yaml')]);

  // Only the files git knows about are sent, so no database or local secret file goes along
  const tree = spawnSync('git', ['archive', '--format=tar', 'HEAD', 'server', 'client'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (tree.status !== 0) throw new Error('Could not pack the source. Run from a git checkout');
  inVm(
    'rm -rf "$HOME/app" && mkdir -p "$HOME/app" "$HOME/data" && tar -x -C "$HOME/app"',
    { input: tree.stdout, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  inVm('cd "$HOME/app/server" && npm ci --omit=dev');
  inVm('cd "$HOME/app/client" && npm ci && VITE_SAME_ORIGIN=true npm run build');
}

function copyClient() {
  run('sh', ['-c', 'rm -rf deploy/dist && mkdir -p deploy/dist']);
  const packed = spawnSync('limactl', ['shell', '--workdir=/', VM, 'sh', '-c', 'tar -c -C "$HOME/app/client/dist" .'], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (packed.status !== 0) throw new Error('Could not copy the built client');
  run('tar', ['-x', '-C', 'deploy/dist'], { input: packed.stdout, stdio: ['pipe', 'inherit', 'inherit'] });
}

function start(host) {
  prepareVm();
  copyClient();

  const server = spawn(
    'limactl',
    ['shell', '--workdir=/', VM, 'sh', '-c', `cd "$HOME/app/server" && exec env ${serverSettings(host).join(' ')} node index.js`],
    { stdio: 'inherit' },
  );
  const caddy = spawn('caddy', ['run', '--config', join(deploy, 'Caddyfile'), '--adapter', 'caddyfile'], {
    stdio: 'inherit',
    env: { ...process.env, LAN_HOST: host, CLIENT_DIST: join(deploy, 'dist') },
  });

  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    caddy.kill();
    server.kill();
    spawnSync('limactl', ['stop', VM], { stdio: 'inherit' });
    process.exit(code);
  };
  for (const child of [server, caddy]) child.on('exit', () => stop(1));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
  console.log(`\nOpen https://${host} after trusting the certificate (see README)`);
}

function backup() {
  run('limactl', ['start', VM]);
  const file = `database-backup-${Date.now()}.db`;
  // SQLite's own backup gives a consistent copy while the server is writing
  inVm(
    `cd "$HOME/app/server" && node -e "require('better-sqlite3')(process.env.HOME + '/data/database.db').backup('/tmp/${file}').then(()=>{})"`,
  );
  run('limactl', ['copy', `${VM}:/tmp/${file}`, join(root, file)]);
  inVm(`rm /tmp/${file}`);
  console.log(`Saved ${file}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'backup') backup();
    else {
      const found = problems(process.env, hasCommand);
      if (found.length > 0) throw new Error(found.join('\n'));
      start(process.env.LAN_HOST);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
