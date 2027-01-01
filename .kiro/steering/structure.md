# Structure

- `server/index.js`: process wiring (environment, Redis, shutdown) only
- `server/app.js`: `startServer()` with REST and WebSocket handlers; dependencies are injected so tests can run it
- `server/test/`: integration tests against a real server on free ports
- `server/auth/`: accounts, sessions and document access; `server/users.js` is the operator command
- `client/src/components/`: React components, one `.jsx` and `.css` pair each
- A larger feature gets its own folder on each side, e.g. `server/assistant/`, `client/src/assistant/`
