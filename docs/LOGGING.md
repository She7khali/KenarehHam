# Logs and bug reports

How Kenareham writes down what it does, where to find it, and how to send a problem to whoever helps you.

## The short version

```bash
./kenareham.sh report          # one block of text with everything needed to find a problem; safe to paste
./kenareham.sh log             # the list of logs, with sizes and how many problems each holds
./kenareham.sh log error 100   # the last 100 lines of one log
./kenareham.sh log find 3fa9c01b   # every line, in every log, that mentions a reference
```

People who use the app have the same idea in their browser: **Account, Help** shows a diagnostics block they can copy, and a button that checks the microphone and camera.

## Where the logs are

The API writes **one file per kind of event** into the folder `deploy/logs/` on the server (inside the container it is `/var/log/kenareham`). Every line is one event:

```
2026-10-18T10:15:03.123Z WARN  auth.login_failed req=3fa9c01b reason=wrong_password user=01M56NPVKPQFG7BQDY9VVSV0TR ip=203.0.113.9
```

time (UTC), level (`DEBUG` `INFO` `WARN` `ERROR`), the event (`kind.name`), then `key=value` pairs. Values with spaces are in quotes; a line never spans two rows.

| File | What goes in it | Examples of events |
|---|---|---|
| `app.log` | the server itself | `starting` (version, settings, which services are configured), `listening`, `stopping`, `redis.error`, `database.pool_error`, `log_files_unavailable` |
| `http.log` | one line per request | method, route (the pattern, such as `/api/servers/:id`, never the real address), status, milliseconds, address. Slow requests (2 s or more) and 429s are `WARN`, 5xx are `ERROR`. Health checks and voice heartbeats are `DEBUG` (hidden by default) |
| `auth.log` | everything about who someone is | `login_ok`, `login_failed` (with the reason), `second_step_failed`, `register_ok`, `owner_created`, `password_changed`, `password_reset_used`, `two_step_enabled/disabled`, `logout`, `logout_everywhere`, `session_revoked`, `account_deleted`, `refused` (the answer an auth route gave) |
| `security.log` | requests that were refused | `rate_limited`, `bad_origin` (a foreign website tried to act for someone), `forbidden`, `realtime_bad_origin`, `realtime_flood` |
| `error.log` | **unexpected failures**, the file to open first | `unhandled` (message, chain of causes, stack, route), `uncaught_exception`, `unhandled_rejection` |
| `admin.log` | changes made in the admin area | `action` (method, route, who, which item) |
| `realtime.log` | the live connection | `connected`, `disconnected` (with the reason), `rejected`, `connection_error` (why a WebSocket could not be opened) |
| `voice.log` | voice and video | `join`, `leave` (with why: left, moved, lost access, moderator, ...), `expired` (heartbeat stopped), `heartbeat_rejected`, `livekit_failed` |
| `push.log` | notifications | `delivery` (kind, sent, failed, gone, skipped), `subscription_removed`, `send_error` (what the push service answered) |
| `files.log` | uploads | `stored`, `rejected` (too large, unreadable), `malware_blocked`, `scanner_failed`, `blob_unreadable` |
| `jobs.log` | background maintenance | `scheduled`, `maintenance_finished` (counts), `maintenance_failed` |
| `client.log` | problems seen **in people's browsers** | `render` (a screen crashed), `error`, `rejection`, `voice` (microphone refused, call could not connect, disconnected), `api`, `network` |
| `backup.log` | backups (written by `kenareham.sh`) | `finished`, `failed` |
| `ops.log` | `update`, `doctor`, `report` runs (written by `kenareham.sh`) | `update_started`, `update_finished`, `update_failed`, `doctor` |

The other services keep their own logs: `./kenareham.sh logs caddy` (HTTPS, certificates, the proxy), `postgres`, `redis`, `livekit`. The container log of the API (`logs api`) repeats `app`, `jobs`, `error` and every warning and error, so it stays short.

## The reference

Every request gets an 8-character reference (for example `3fa9c01b`). It is:

- sent back in the `X-Request-Id` header,
- written on **every log line** of that request (`req=3fa9c01b`), whichever file the line lands in, and, once the person is signed in, `user=<id>` as well,
- shown to the person when the server fails unexpectedly: *"Something went wrong on the server. (Reference: 3fa9c01b)"*. A screen that crashes in the browser shows its own reference, which is written to `client.log` as `d_ref`.

So the whole story of a problem is one search:

```bash
./kenareham.sh log find 3fa9c01b
```

## How to report a problem (step by step)

1. Run `./kenareham.sh report` on the server. It takes about half a minute and prints one block of text (it is also saved in `reports/`; the newest 10 are kept). Copy all of it.
2. Paste it to whoever helps you, together with **what the person did and roughly when**, and the reference if the screen showed one.
3. If a member has trouble (a call, the microphone, notifications), ask them to open **Account, Help**, press *Check microphone* if it is about sound, and send the diagnostics block.

`report` holds: version, mode, domain, operating system, memory and disk, the state of every service, the result of `doctor`, how many errors and warnings each log had in the last 24 hours, all warnings and errors of the last 24 hours, the tail of each log, the tail of each container's log, the setup log and the state of the last backup. Options: `--lines N` (longer tails), `--no-save`.

## What is never written down

- **Message text, search words, file names, channel names, passwords, session cookies, keys, tokens.** The request log uses the route pattern, so a query string (a search, a code) never reaches it. Values under names such as `password`, `token`, `cookie` or `secret` are replaced, and long token-like strings are masked, as a second net.
- **The name typed into a failed sign-in.** People mistype passwords into that box. The log shows `reason=unknown_user name_tag=5a2567aa`: the tag is the same for the same name, so repeated guessing is visible, but the name cannot be read back. A failed sign-in for an existing account names the account by its id.
- Browsers can only send what the app puts into a report (an error, the page without its query string, the app version, microphone and camera permission states and device **counts**, never device names), and the server accepts at most 5 per request and 30 requests a minute per address.

What **is** written: addresses (every line about a request, sign-in or connection has the visitor's address), account ids, browser identification on sign-ins, room and channel ids, sizes and counts. These are the things a server owner needs to stop abuse, and they live only in files on your server. Size-based rotation decides how long they stay (below); delete the folder's contents whenever you like.

`report` is shared with other people, so it also shortens every IP address (`203.0.x.x`), hides e-mail addresses, long token-like strings, secret-looking values and the one-time setup token.

## Size, rotation, settings

Each file is rotated at 10 MB and 5 files are kept per kind (`http.log`, `http.log.1` ... `http.log.4`), so the logs stop at roughly 600 MB in the very worst case and far less in practice. In `.env`:

| Setting | Default | Meaning |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug` also records heartbeats and health checks (only while chasing a problem), `warn` and `error` record less |
| `LOG_MAX_MB` | `10` | size of one file before it rotates |
| `LOG_KEEP` | `5` | files kept per kind (2 to 30) |

Then `./kenareham.sh restart api`.

## When the log files cannot be written

Logging never breaks the app. If `deploy/logs` is not writable by the API (it runs as user 1000), the API prints one warning (`app.log_files_unavailable`) and keeps writing everything to the container log (`./kenareham.sh logs api`). `doctor` and `diagnose` notice it and tell you the fix: `sudo chown -R 1000:1000 deploy/logs` and `./kenareham.sh restart api`. Every `kenareham.sh` command creates the folder with the right owner, so this only happens when `docker compose` is started by hand on a new server.

## Reading a line: examples

```
auth.login_failed req=a56193b3 reason=unknown_user name_tag=5a2567aa ip=203.0.113.9
```
someone tried a name that does not exist (nobody can tell which name).

```
error.unhandled req=3fa9c01b method=POST route=/api/channels/:id/attachments err="connect ENOENT /data/uploads" stack="..."
```
the upload failed because the uploads folder is missing: the stack shows where.

```
voice.join user=01M5... room=vc:01M6... people_before=1 can_speak=true livekit_url=wss://kenareham.3moho.ir
client.voice user=01M5... message="Permission denied" name=NotAllowedError area=mic-on-join d_mic_permission=denied
```
the join worked on the server, then the browser refused the microphone: the fix is in the browser (the padlock next to the address), not on the server.

```
realtime.disconnected user=01M5... reason="transport close" seconds=5
```
the live connection dropped after 5 seconds: look at `caddy` and the network, not the API.

## For developers

`apps/api/src/logging.ts` holds the logger (categories, formatting, redaction, files, rotation) and `requestContext`, an `AsyncLocalStorage` that adds `req=` and `user=` to every line written while a request is handled. Services call `ctx.logs.<kind>.<level>('event', { fields })`. Tests read the lines through the `tap` option (`makeTestApp().lines`). Decisions: ADR-075 to ADR-078.
