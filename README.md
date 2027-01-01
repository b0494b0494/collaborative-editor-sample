# Collaborative Document Editor

Real-time collaborative document editor with Redis caching.

## Tech Stack

- **Frontend**: React + Vite + Tiptap (Notion-like rich text editor)
- **Backend**: Node.js + Express
- **Database**: SQLite (persistent storage)
- **Cache**: Redis (in-memory, real-time data)
- **Real-time**: Yjs (CRDT) + WebSocket

## Quick Start

```bash
# Start all services with Docker
docker-compose up --build

# Or in detached mode
docker-compose up -d --build
```

**Access:**
- Frontend: http://localhost:5173
- API: http://localhost:3001
- Redis: localhost:6380

**Stop:**
```bash
docker-compose down
```

## Local Development

```bash
# Install dependencies
npm run install:all

# Start dev servers
npm run dev
```

## Accounts

Everyone signs in with their own account. There is no registration screen: the person who runs the server creates accounts, and types each password at a prompt (12 characters or more).

```bash
node server/users.js add alice
```

With Docker, run `docker compose exec server node users.js add alice` instead.

| Command | Effect |
|---|---|
| `add NAME` | Create an account |
| `passwd NAME` | Set a new password, end the user's sessions, and re-enable a disabled account |
| `disable NAME` | Block sign-in and end the user's sessions |
| `claim NAME` | Give every document without an owner to this account |
| `logout-all` | End every session |
| `events` | Show recent sign-ins and failures |

Users change their own password with **Password** in the sidebar.

Documents created before accounts existed have no owner and are hidden until you run `claim`. Back up `server/database.db` before upgrading.

A document is visible to its owner and to the users the owner adds with **Share**. Shared users can read and edit. Only the owner can delete or share.

## LAN access over HTTPS

The app is local only by default: other devices cannot reach it. LAN access has to be allowed each time with `ALLOW_LAN=true`.

Other devices on your home or office network can use the editor. [Caddy](https://caddyserver.com) serves it over HTTPS, and the app server itself listens only on this computer. Do not forward ports to it from the internet.

```bash
brew install caddy
```

To keep it inside the project instead, unpack the `mac_arm64` (or your platform's) archive from [Caddy's releases](https://github.com/caddyserver/caddy/releases) so that `.tools/caddy` exists, after checking it against the release's checksum file. Its certificate authority is then in `.tools/data/caddy/pki/authorities/local/`, including the private key, so do not share the `.tools` folder.

```bash
LAN_HOST=my-mac.local npm run lan -- users add alice
```

```bash
ALLOW_LAN=true LAN_HOST=my-mac.local npm run lan
```

`LAN_HOST` is the name or IPv4 address other devices will open. Press Ctrl+C to stop. The AI assistant is off in this mode. If ports 3001 or 1234 are taken, set `LAN_API_PORT` and `LAN_WS_PORT`.

The database is in `data/`. To keep documents from `npm run dev`, stop both and copy `server/database.db` there first.

The server runs under Node's permission model: it can read its own code, use `data/`, and cannot start programs. This limits what a bug can reach. It is not a strong barrier against hostile code, because the database driver needs native addons.

### Running the server in a virtual machine

For a stronger barrier, for example on a network with people you do not know, run the server and database in a small Linux VM ([Lima](https://lima-vm.io), 2 GiB, no access to your files):

```bash
brew install lima
```

```bash
ALLOW_LAN=true LAN_HOST=my-mac.local LAN_VM=true npm run lan
```

The first start downloads a Linux image and Node.js. Only committed files are copied into the VM. Accounts live in the VM's own database:

```bash
limactl shell --workdir=/ collab-editor sh -c 'cd "$HOME/app/server" && DB_DIR="$HOME/data" node users.js add alice'
```

Back up that database to this folder with `npm run lan -- backup`. Deleting the VM deletes it.

### Trusting the certificate

Caddy creates its own certificate authority on this computer. Copy only the **root certificate** (`root.crt`, on macOS in `~/Library/Application Support/Caddy/pki/authorities/local/`) to each device and mark it as trusted. Never copy `root.key`.

A device that trusts this authority accepts any certificate it signs, **for any website**. Anyone who controls this computer could then impersonate websites to that device. Trust it only on devices you manage.

To undo: remove the certificate from each device, stop LAN mode, and delete the `Caddy/pki/authorities/local` folder. If you used the VM, back up and then run `limactl delete collab-editor`.

## Tests

No network or API key is needed.

```bash
cd server && npm test
cd client && npm test
```

## AI assistant (optional)

Type an instruction, review each proposed edit, and accept the ones you want. It is off by default. It uses a model on your own computer, so document text stays there and there is no API cost.

Start a model server. With [llama.cpp](https://github.com/ggml-org/llama.cpp), the first run downloads about 1.3 GB:

```bash
llama-server -hf unsloth/Qwen3.5-2B-GGUF:Q4_K_M --no-mmproj -c 8192 --parallel 1 --sleep-idle-seconds 60 --cache-ram 0 --ctx-checkpoints 1 --cors-origins localhost --reasoning off --port 9931
```

`-c` and `--parallel 1` bound memory use, `--sleep-idle-seconds` unloads the model after a minute of idling, `--cache-ram 0 --ctx-checkpoints 1` keep old prompts from piling up in memory, and `--cors-origins localhost` stops other websites from calling the model server. Then start the app:

```bash
ASSISTANT_ENABLED=true npm run dev
```

This 2B model suits a computer with 8 GB of memory. Its suggestions need checking: in the eval it once proposed a change to a sentence that was already correct. With more memory, `unsloth/Qwen3.5-4B-GGUF:Q4_K_M` (2.7 GB) is an alternative.

Ollama and LM Studio also work: set `ASSISTANT_BASE_URL` (for Ollama `http://127.0.0.1:11434/v1`) and `ASSISTANT_MODEL`. Make sure their context size is at least 8192, because a smaller window can silently cut off the document.

| Variable | Default | Purpose |
|---|---|---|
| `ASSISTANT_BASE_URL` | `http://127.0.0.1:9931/v1` | Chat completions server. It must be on this computer |
| `ASSISTANT_MODEL` | provider default | Model name |
| `ASSISTANT_MAX_DOCUMENT_CHARS` | 5000 | Largest document accepted |

One request runs at a time, 20 per hour. There is no cloud AI option: document text is only sent to a model server on this computer.

`cd server && npm run eval` runs the evaluation against the configured model.

## Configuration

All ports are published on localhost only. The app does not provide HTTPS, so passwords and session cookies travel unencrypted: do not expose it to a network without HTTPS in front of it, and then set `COOKIE_SECURE=true`. Open the page and reach the API by the same host name, or the session cookie is not sent. Other web apps on that host name also receive the cookie.

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `127.0.0.1` | Address the server listens on. Anything but loopback is refused outside Docker |
| `COOKIE_SECURE` | `false` | Send the session cookie over HTTPS only |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated browser origins allowed to connect |

## Features

- ? Real-time collaborative editing with Notion-like rich text
- ?? Automatic saving (SQLite)
- ? Redis caching for performance
- ?? Multiple document management
- ?? Rich text formatting (headings, lists, bold, italic, code)
- ?? Collaborative cursors (see other users typing)
- ?? Docker support

## License

MIT License
