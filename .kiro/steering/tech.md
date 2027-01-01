# Technology

- Client: React 18, Vite, Tiptap 2, Yjs, y-websocket
- Server: Node.js 22+ (ES modules, plain JavaScript), Express, ws, better-sqlite3, ioredis (cache only)
- AI: only a local model over the OpenAI-compatible API, on this computer; no cloud AI service
- Tests: `node --test` (no extra test framework). `cd server && npm test`

## Rules
- Code comments and documentation are written in English (see `.cursorrules`)
- MIT-compatible dependencies only
- Secrets come from environment variables and are never committed or logged
- Validate all client input; restrict browser origins; publish ports on localhost only; other devices connect only through LAN mode, which is off until allowed
