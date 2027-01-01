# Design: user accounts

## Overview
Add local accounts, cookie sessions and per-document access to the existing server, without new dependencies.

### Non-Goals
Self-registration, email reset, external providers, read-only sharing, HTTPS termination.

## Architecture
One new server folder, `server/auth/`, that `app.js` calls before every document operation. One new client folder, `client/src/auth/`.

### File Structure Plan
| File | Change |
|---|---|
| `server/auth/schema.js` | new: tables and the additive migration |
| `server/auth/passwords.js` | new: `hashPassword`, `verifyPassword` (`crypto.scrypt`) |
| `server/auth/sessions.js` | new: create, look up, revoke |
| `server/auth/routes.js` | new: sign-in, sign-out, current user, sign-in throttling |
| `server/auth/access.js` | new: `roleFor(userId, docId)` returns `owner`, `collaborator` or `null` |
| `server/users.js` | new: operator command |
| `server/app.js` | require a session; filter by access; sharing routes; check WebSocket upgrades |
| `client/src/auth/` | new: `api.js` (fetch with credentials), `SignIn.jsx`, `ShareDialog.jsx` |
| `client/src/App.jsx`, `Editor.jsx`, `AssistantPanel.jsx` | use `api.js`; account name on cursors; sign out |

## Data Models
- `users(id, name UNIQUE, password_hash, disabled, created_at)`; name matches `^[a-z0-9_-]{2,32}$`
- `sessions(token_hash PRIMARY KEY, user_id, expires_at)`
- `documents.owner_id` added with `ALTER TABLE` when missing; existing rows stay `NULL` and are visible to nobody
- `shares(document_id, user_id)`, primary key on both; removed with the document

## Components and Interfaces

### Identity boundary
Only the sign-in route checks a password. It ends by creating a session for a user id, and access control, sharing and sockets depend on that session alone. An external identity provider (or a local emulator of one) can later be added as another route that ends the same way, without changing the rest. This spec does not build it.

### Passwords and sessions
- scrypt with N=2^15, r=8, p=3 and a 16-byte salt; parameters are stored with the hash. At most 2 hashes run at once, to bound memory use
- An unknown name is verified against a dummy hash, so timing does not reveal which names exist
- Passwords are 12 to 128 characters
- The token is 32 random bytes. Only its SHA-256 is stored
- Cookie `session`: `HttpOnly`, `SameSite=Strict`, `Path=/`, 7 days, `Secure` when `COOKIE_SECURE=true`

### API
| Method and path | Who | Result |
|---|---|---|
| `POST /api/auth/login` | anyone | 200 with `{name}`, 401, or 429 with `Retry-After` |
| `POST /api/auth/logout` | signed in | 204 |
| `GET /api/auth/me` | signed in | `{name}` |
| `GET /api/documents` | signed in | owned and shared documents, each with `role` |
| `POST /api/documents` | signed in | new document owned by the caller; the id is always made by the server |
| `GET /api/documents/:id` | owner, collaborator | metadata |
| `DELETE /api/documents/:id` | owner | 403 for a collaborator |
| `GET`, `POST /api/documents/:id/shares` | owner | list, add `{name}` |
| `DELETE /api/documents/:id/shares/:name` | owner | remove and disconnect |
| `/api/assistant` | signed in | unchanged otherwise |

Without a session every route except sign-in answers 401. Without access a document answers 404.

### Real-time connection
- The upgrade is refused without a valid session and an allowed origin; without access the socket closes with 4404
- Each connection remembers its user and session. Removing a share or signing out closes it at once
- The operator command runs in another process, so the server rechecks the sessions of open connections every 5 seconds. This also enforces expiry
- An awareness update whose user name differs from the account name is dropped, so names on cursors cannot be forged

### Operator command
`node server/users.js add|passwd|disable NAME` and `node server/users.js claim NAME` (gives every ownerless document to the account). The password is typed at a prompt without echo or piped on standard input, never passed as an argument. `passwd` and `disable` delete the user's sessions.

## Security Considerations
- Cross-site requests: `SameSite=Strict` plus the existing origin check, with CORS `credentials: true` for the allowed origins only
- Cookies need the page and the API on the same host name. The client therefore builds the API and WebSocket addresses from `location.hostname` unless configured
- Browsers share cookies between ports of one host, so another local web app on the same host name receives the cookie
- Sign-in throttling (per name and per address, doubling delay, in memory) lets an attacker delay a known name. Accepted for a local app
- The document list and metadata caches in Redis are removed, so a cached answer can never bypass the access check

## Requirements Traceability
| Requirements | Where |
|---|---|
| 1.1 to 1.4 | `users.js`, `passwords.js`; no registration route |
| 1.5 | no request bodies or cookies are logged |
| 2.1 to 2.5 | `routes.js`, `sessions.js`, connection recheck |
| 3.1 to 3.5 | `access.js`, API and connection checks |
| 4.1 to 4.3 | sharing routes |
| 4.4 | awareness check, `Editor.jsx` |
| 5.1 to 5.3 | additive migration, `claim` |

## Testing Strategy
- Integration tests against a real server: each route as visitor, owner, collaborator and stranger; socket refusal and disconnect; forged cursor name
- Unit tests: password hashing, throttling, migration of a database from the current version
- Existing tests sign in through a shared helper
- One browser run with two users
