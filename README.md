# Collaborative Document Editor

A real-time collaborative document editor with user accounts and an optional AI writing assistant that runs on your own computer.

**The app is local only by default.** Other devices cannot reach it unless you allow LAN access, and the AI assistant only sends document text to a model server on this computer.

## Features

- Real-time collaborative rich text editing (headings, lists, bold, italic, code)
- Collaborator cursors with account names
- User accounts, and per-document sharing
- Automatic saving to SQLite, with optional Redis caching
- Optional AI assistant that proposes edits for you to accept or reject
- Optional HTTPS access from your home or office network

## Tech stack

- **Frontend:** React, Vite, Tiptap
- **Backend:** Node.js, Express, WebSocket
- **Collaboration:** Yjs (CRDT)
- **Storage:** SQLite, Redis (optional cache)

## Quick start

You need Node.js 22.13 or later (developed and tested with Node.js 26).

```bash
npm run install:all
```

```bash
node server/users.js add alice
```

```bash
REDIS_ENABLED=false npm run dev
```

Open http://localhost:5173 and sign in. The API uses port 3001 and the WebSocket server uses port 1234.

Leave out `REDIS_ENABLED=false` if you have Redis running on port 6379.

### With Docker

```bash
docker compose up -d --build
```

```bash
docker compose exec server node users.js add alice
```

Open http://localhost:5173. Redis is published on port 6380, and all ports are published on this computer only. Stop with `docker compose down`.

## Accounts and sharing

There is no registration screen. The person who runs the server creates accounts and types each password at a prompt (12 characters or more).

Run these as `node server/users.js <command>`:

| Command | Effect |
|---|---|
| `add NAME` | Create an account |
| `passwd NAME` | Set a new password, end the user's sessions, and re-enable a disabled account |
| `disable NAME` | Block sign-in and end the user's sessions |
| `claim NAME` | Give every document without an owner to this account |
| `logout-all` | End every session |
| `events` | Show recent sign-ins and failures |

Users change their own password with **Password** in the sidebar.

A document is visible to its owner and to the users the owner adds with **Share**. Shared users can read and edit. Only the owner can delete or share.

Documents created before accounts existed have no owner and are hidden until you run `claim`. Back up `server/database.db` before upgrading.

## AI assistant (optional)

Type an instruction, review each proposed edit, and accept the ones you want. It is off by default. There is no cloud AI option and no API key.

Start a model server. With [llama.cpp](https://github.com/ggml-org/llama.cpp), the first run downloads about 1.3 GB:

```bash
llama-server -hf unsloth/Qwen3.5-2B-GGUF:Q4_K_M --no-mmproj -c 8192 --parallel 1 --sleep-idle-seconds 60 --cache-ram 0 --ctx-checkpoints 1 --cors-origins localhost --reasoning off --port 9931
```

`-c` and `--parallel 1` bound memory use, `--sleep-idle-seconds` unloads the model after a minute of idling, `--cache-ram 0 --ctx-checkpoints 1` keep old prompts from piling up in memory, and `--cors-origins localhost` stops other websites from calling the model server.

Then start the app:

```bash
ASSISTANT_ENABLED=true REDIS_ENABLED=false npm run dev
```

This 2B model suits a computer with 8 GB of memory. Check its suggestions: in the eval it once proposed a change to a sentence that was already correct. With more memory, `unsloth/Qwen3.5-4B-GGUF:Q4_K_M` (2.7 GB) is an alternative.

Ollama and LM Studio also work: set `ASSISTANT_BASE_URL` (for Ollama `http://127.0.0.1:11434/v1`) and `ASSISTANT_MODEL`. Make sure their context size is at least 8192, because a smaller window can silently cut off the document.

| Variable | Default | Purpose |
|---|---|---|
| `ASSISTANT_BASE_URL` | `http://127.0.0.1:9931/v1` | Chat completions server. Only an address on this computer is accepted |
| `ASSISTANT_MODEL` | `local` | Model name sent to the server |
| `ASSISTANT_MAX_DOCUMENT_CHARS` | `5000` | Largest document accepted |

One request runs at a time, 20 per hour.

## LAN access over HTTPS (optional)

Other devices on your home or office network can use the editor. [Caddy](https://caddyserver.com) serves it over HTTPS, and the app server itself listens only on this computer. LAN access has to be allowed each time with `ALLOW_LAN=true`. Do not forward ports to it from the internet.

### 1. Install Caddy

```bash
brew install caddy
```

To keep it inside the project instead, download the archive for your platform from [Caddy's releases](https://github.com/caddyserver/caddy/releases), check it against the release's checksum file, and unpack it so that `.tools/caddy` exists.

### 2. Create an account and start

LAN mode has its own database in `data/`.

```bash
npm run lan -- users add alice
```

```bash
ALLOW_LAN=true LAN_HOST=my-mac.local npm run lan
```

`LAN_HOST` is the name or IPv4 address other devices will open. Press Ctrl+C to stop. The AI assistant is off in this mode. If ports 3001 or 1234 are taken, set `LAN_API_PORT` and `LAN_WS_PORT`.

To keep documents from `npm run dev`, stop both and copy `server/database.db` to `data/` first.

The server runs under Node's permission model: it can read its own code, use `data/`, and cannot start programs. This limits what a bug can reach. It is not a strong barrier against hostile code, because the database driver needs native addons.

### 3. Trust the certificate on each device

Caddy creates its own certificate authority on this computer. Copy only the **root certificate** (`root.crt`) to each device and mark it as trusted. **Never copy `root.key`.** The files are in:

| Caddy installation | Folder |
|---|---|
| Homebrew on macOS | `~/Library/Application Support/Caddy/pki/authorities/local/` |
| `.tools/caddy` | `.tools/data/caddy/pki/authorities/local/` |

The folder holds the private key too, so do not share it (or the `.tools` folder).

A device that trusts this authority accepts any certificate it signs, **for any website**. Anyone who controls this computer could then impersonate websites to that device. Trust it only on devices you manage.

To undo: remove the certificate from each device, stop LAN mode, and delete the folder above.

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

Back up that database to this folder with `npm run lan -- backup`. Deleting the VM (`limactl delete collab-editor`) deletes it.

## Configuration

`npm run dev` and Docker serve plain HTTP, so keep them on this computer and use LAN mode for other devices. Open the page and reach the API by the same host name, or the session cookie is not sent. Other web apps on that host name also receive the cookie.

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `127.0.0.1` | Address the server listens on. Anything but loopback is refused outside Docker |
| `COOKIE_SECURE` | `false` | Send the session cookie over HTTPS only |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated browser origins allowed to connect |
| `DB_DIR` | `server/` | Folder for `database.db` |
| `REDIS_ENABLED` | `true` | Set to `false` to run without Redis |
| `REDIS_HOST`, `REDIS_PORT` | `localhost`, `6379` | Redis server |

## Tests

No network or API key is needed.

```bash
npm test --prefix server
```

```bash
npm test --prefix client
```

With a model server running, `npm run eval --prefix server` evaluates the assistant against it.

## What has not been verified

- LAN access from a second device
- The virtual machine option
- The Docker build and setup

## License

MIT License
