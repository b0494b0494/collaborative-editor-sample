// `npm run lan`: Caddy on this computer serves the app over HTTPS. The app server runs with
// Node's permission model, or inside a Lima VM when LAN_VM=true.
// `npm run lan -- users add NAME` manages accounts. With a VM, `-- backup` copies the database out.
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync, realpathSync } from 'fs';
import { isIP } from 'net';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';

const deploy = dirname(fileURLToPath(import.meta.url));
const root = join(deploy, '..');
export const VM = 'collab-editor';

// A copy of Caddy kept inside the project, like a virtual environment, is preferred
const tools = join(root, '.tools');
const localCaddy = join(tools, 'caddy');

const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

// Returns the reasons not to start. IPv6 addresses are not supported.
export function problems(env, hasCommand) {
  const found = [];
  if (env.ALLOW_LAN !== 'true') found.push('LAN access is off. Set ALLOW_LAN=true to let other devices connect');
  const host = env.LAN_HOST;
  if (!host) found.push('Set LAN_HOST to the name or address devices will open, for example my-mac.local');
  else if (isIP(host) !== 4 && !HOST_NAME.test(host)) found.push('LAN_HOST must be a plain host name or IPv4 address');
  else if (host === 'localhost' || host.startsWith('127.') || host === '0.0.0.0') {
    found.push('LAN_HOST must be an address that other devices can reach');
  }
  if (!hasCommand('caddy')) found.push('Caddy is not installed: put it in .tools/ or run brew install caddy');
  if (env.LAN_VM === 'true' && !hasCommand('limactl')) found.push('Lima is not installed: brew install lima');
  return found;
}

// The ports can be moved when another program uses them. The VM always uses the defaults.
export const ports = (env) => {
  const pick = (value, fallback) => (env.LAN_VM !== 'true' && /^[0-9]{2,5}$/.test(value ?? '') ? value : fallback);
  return { PORT: pick(env.LAN_API_PORT, '3001'), WS_PORT: pick(env.LAN_WS_PORT, '1234') };
};

// Set here, not taken from the shell, so that LAN mode cannot run with weaker protection
export const serverSettings = (host) => ({
  HOST: '127.0.0.1',
  COOKIE_SECURE: 'true',
  TRUST_PROXY: 'loopback',
  ALLOWED_ORIGINS: `https://${host}`,
  ASSISTANT_ENABLED: 'false',
  REDIS_ENABLED: 'false',
});

export const dataDir = (env) => resolve(env.DB_DIR || join(root, 'data'));

// The server may read its own code and use its data folder, and nothing else. It cannot start
// programs. This limits what a bug can reach; it is not a barrier against hostile code,
// because the database driver needs native addons.
export function permissionArgs(serverDir, data) {
  return [
    '--permission',
    `--allow-fs-read=${serverDir}`,
    `--allow-fs-read=${data}`,
    `--allow-fs-write=${data}`,
    '--allow-addons',
    // Newer Node versions restrict the network too
    ...(process.allowedNodeEnvironmentFlags.has('--allow-net') ? ['--allow-net'] : []),
  ];
}

const hasCommand = (name) =>
  (name === 'caddy' && existsSync(localCaddy)) || spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name]).status === 0;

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

function startServer(host) {
  const settings = serverSettings(host);
  if (process.env.LAN_VM === 'true') {
    prepareVm();
    copyClient();
    const assignments = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
    return spawn(
      'limactl',
      ['shell', '--workdir=/', VM, 'sh', '-c', `cd "$HOME/app/server" && exec env ${assignments.join(' ')} DB_DIR="$HOME/data" node index.js`],
      { stdio: 'inherit' },
    );
  }

  run('npm', ['run', 'build', '--', '--outDir', join(deploy, 'dist'), '--emptyOutDir'], {
    cwd: join(root, 'client'),
    env: { ...process.env, VITE_SAME_ORIGIN: 'true' },
  });
  const serverDir = realpathSync(join(root, 'server'));
  mkdirSync(dataDir(process.env), { recursive: true, mode: 0o700 });
  const data = realpathSync(dataDir(process.env));
  // Only what the server needs is passed on, so keys in the shell stay out of it
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...settings, ...ports(process.env), DB_DIR: data };
  return spawn(process.execPath, [...permissionArgs(serverDir, data), join(serverDir, 'index.js')], {
    cwd: serverDir,
    stdio: 'inherit',
    env,
  });
}

function start(host) {
  const server = startServer(host);
  const caddy = spawn(existsSync(localCaddy) ? localCaddy : 'caddy', ['run', '--config', join(deploy, 'Caddyfile'), '--adapter', 'caddyfile'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      // With the project copy, its certificate authority also stays in the project folder
      ...(existsSync(localCaddy) && { XDG_DATA_HOME: join(tools, 'data'), XDG_CONFIG_HOME: join(tools, 'config') }),
      LAN_HOST: host,
      CLIENT_DIST: join(deploy, 'dist'),
      API_PORT: ports(process.env).PORT,
      WS_PORT: ports(process.env).WS_PORT,
    },
  });

  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    caddy.kill();
    server.kill();
    if (process.env.LAN_VM === 'true') spawnSync('limactl', ['stop', VM], { stdio: 'inherit' });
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
    else if (process.argv[2] === 'users') {
      mkdirSync(dataDir(process.env), { recursive: true, mode: 0o700 });
      run(process.execPath, [join(root, 'server', 'users.js'), ...process.argv.slice(3)], {
        env: { ...process.env, DB_DIR: dataDir(process.env) },
      });
    } else {
      const found = problems(process.env, hasCommand);
      if (found.length > 0) throw new Error(found.join('\n'));
      start(process.env.LAN_HOST);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
