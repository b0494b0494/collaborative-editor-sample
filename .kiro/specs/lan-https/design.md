# Design: LAN access over HTTPS

## Overview
Caddy is the only thing listening on the network. It ends HTTPS, serves the built client and forwards the API and the real-time connection to the app on loopback. The app keeps its own sign-in and access checks.

```
device ──HTTPS :443──▶ Caddy ──▶ client/dist          (static files)
       ──HTTP  :80───▶ (redirect)  ├─▶ 127.0.0.1:3001  /api/*
                                   └─▶ 127.0.0.1:1234  /ws/*
```

## Isolating the app server
**Default, no VM:** the server runs on the Mac under Node's permission model (read its code, read and write `data/`, native addons and network allowed, no child processes). It costs no extra memory. It is not a barrier against hostile code.

**Optional, `LAN_VM=true`:** the server and database run in a small Lima VM. Caddy stays on the Mac.

| Layout | Device addresses seen | Isolation of the app | Memory |
|---|---|---|---|
| **Caddy on the Mac, app in a Lima VM** (for the VM option) | yes | yes | one VM, limited to 2 GiB |
| Caddy and app both in Docker Desktop | usually not, because its port forwarding replaces the source address | yes | the Docker Desktop VM took the most memory on this computer |
| Caddy and app both in a VM with its own LAN address | yes | yes | needs an extra privileged network helper |

Per-device throttling depends on seeing each device's address, which decides the layout.

- `deploy/lima.yaml`: 2 CPUs, 2 GiB, no host folders mounted. Only port 3001 and 1234 are forwarded, to the Mac's loopback
- The source is copied into the VM; `npm ci` and the client build run there, and the built client is copied back for Caddy
- The database lives on the VM disk. A documented command copies a backup to the Mac
- Deleting the VM deletes the database, so the removal steps say to back up first
- The AI assistant stays off in LAN mode for this phase, because the model server listens only on the Mac's loopback

## File Structure Plan
| File | Change |
|---|---|
| `deploy/Caddyfile` | new: the entry point |
| `deploy/lima.yaml` | new: the VM |
| `deploy/lan.js` | new: checks settings, prepares the VM, starts the server in it and Caddy on the Mac, stops both together |
| `server/auth/routes.js` | password change, new throttle policy, cookie name, sign-in records |
| `server/auth/events.js` | new: sign-in records |
| `server/users.js` | new commands `logout-all`, `events` |
| `server/index.js`, `app.js` | `TRUST_PROXY` setting |
| `client/src/auth/api.js` | same-origin addresses when built for LAN |
| `client/src/auth/PasswordDialog.jsx` | new |

## Entry point
- Operator sets `LAN_HOST` to a host name or address, for example `my-mac.local`
- `tls internal`: Caddy makes a local certificate authority on this computer. `skip_install_trust`, so that nothing changes a trust store by itself
- `admin off`; `default_sni` so that an IP address works
- Response headers: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security` for one day, short so that LAN mode can be undone
- Caddy replaces `X-Forwarded-For` sent by clients

## Fail-safe start
`npm run lan` stops with a message, starting nothing, when `LAN_HOST` is missing or not a plain host name or address, when Caddy or Lima is not installed, or when the VM or the client build fails. Inside the VM it sets `HOST=127.0.0.1`, `COOKIE_SECURE=true`, `TRUST_PROXY=loopback` and `ALLOWED_ORIGINS=https://$LAN_HOST` itself, overriding the shell. The server refuses to start with `TRUST_PROXY` set and a `HOST` that is not loopback. If the server or Caddy exits, the other is stopped.

## Authentication changes

### Cookie
With `COOKIE_SECURE=true` the cookie is `__Host-session`, which only this host can set.

### Throttling
| Counter | Free failures | Longest delay | Meets |
|---|---|---|---|
| name and address | 5 | 15 min | 5.2 |
| address | 20 | 15 min | 2.3 |
| name, all addresses | 20 | 30 s | 5.3 |

A success clears only the name-and-address counter, so signing in to one account does not reset the guessing budget for others. Idle counters expire after 15 minutes. Other devices can still slow a known name by at most 30 seconds.

### Password change
`POST /api/auth/password` with `{current, next}`, signed in and throttled like sign-in. On success every other session of the user ends and its connections close.

### Records
Table `auth_events(at, name, address, kind)`, newest 10,000 rows. `kind` is `success`, `failure`, `throttled` or `password-changed`. A name is stored only if the account exists, otherwise `(unknown)`, because people sometimes type a password into the name field. `node server/users.js events` lists them.

## Setup and removal (documentation)
1. Install Caddy and Lima, set `LAN_HOST`, run `npm run lan`
2. Copy only the root **certificate** from Caddy's data folder to each device and trust it there. The private key stays on this computer
3. Removal: delete the certificate from each device, and delete Caddy's local authority on this computer

The documentation states that a trusted device accepts any certificate this authority signs, for any site, so whoever controls this computer could impersonate sites to that device.

## Requirements Traceability
| Requirements | Where |
|---|---|
| 1.1 to 1.4 | Caddyfile, `lan.js`, loopback binding |
| 2.1 to 2.5 | `lan.js`, server setting check, Caddy forwarding |
| 3.1 to 3.4 | `lan.js`, README |
| 4.1 to 4.3 | `lima.yaml`, `lan.js` uses the built client and no watcher |
| 5.1 to 5.6 | `routes.js`, `events.js`, `users.js` |

## Testing Strategy
- Server tests: forwarded address honored only from loopback, each throttle counter, password change ends other sessions, records never contain a password, `logout-all`
- `lan.js`: each refusal
- With Caddy installed: redirect, HTTPS sign-in and live editing on this computer, and that ports 3001 and 1234 are not reachable from the LAN address
- A second device is the operator's check

## Open items
- Neither Caddy nor Lima is installed on this computer. Installing them is the operator's decision. Lima downloads a Linux image on first start
- The VM's real memory use, and that forwarded ports stay on loopback, are checked during implementation
- Binding ports 80 and 443 without administrator rights, and the Caddy directives above, are confirmed against the installed version during implementation
