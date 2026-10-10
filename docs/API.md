# HTTP API reference (v0.2.0)

Base path `/api`. JSON in, JSON out. Errors: `{ "error": { "code": "snake_case", "message": "...", "issues"?: [{path,message}] } }`.
Authentication: session cookie (`__Host-kn_session` over HTTPS, `kn_session` in dev), `HttpOnly; Secure; SameSite=Strict`.
Unsafe methods (POST/PUT/PATCH/DELETE): an `Origin` header, if present, must equal `PUBLIC_ORIGIN`; `Sec-Fetch-Site: cross-site` is rejected (403 `bad_origin`).
Every response carries `Cache-Control: no-store`. Global limit: 600 requests/min/IP (429 `rate_limited`, `Retry-After`).

Source of truth: `apps/api/src/http/routes-*.ts`. Update this file when routes change.

## Public

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{status:"ok"}` or 503 `degraded` (checks DB + KV) |
| GET | `/public-config` | `{version, needsSetup, registrationEnabled}` |
| POST | `/setup` | `{token, username, displayName, password}`; only while no user exists; creates `owner`, sets cookie. 403 `invalid_setup_token`, 10 failures/h/IP |
| POST | `/auth/register` | `{referralCode, username, displayName, password}`; 201 + cookie. Errors: `invalid_referral`, `username_taken` (409), `registration_closed` (403), `password_*`. 10 failed attempts/h/IP |
| POST | `/auth/login` | `{username, password}` -> `{needs2fa:false,user}` + cookie, or `{needs2fa:true,challenge}` (no cookie yet). Limits: 5 fails/15 min per user+IP, 30/h per user, 40/15 min per IP |
| POST | `/auth/login/2fa` | `{challenge, code}` or `{challenge, recoveryCode}`; challenge lives 5 min, burned after 5 wrong tries |
| POST | `/auth/reset-password` | `{username, code, newPassword}` with an admin-issued code (`RST-XXXXX-XXXXX`, 24 h, single use); signs the user out everywhere; 204 |

## Authenticated (any signed-in user)

| Method | Path | Notes |
|---|---|---|
| GET | `/auth/me` | `{user, sessionId}` |
| POST | `/auth/logout` / `/auth/logout-all` | 204; clears cookie |
| GET | `/auth/sessions` | `{sessions:[{sid,createdAt,lastSeenAt,ip,userAgent,current}]}` |
| DELETE | `/auth/sessions/:sid` | own sessions only (404 otherwise) |
| POST | `/auth/password` | `{currentPassword,newPassword}`; revokes other sessions; 204 |
| PATCH | `/auth/profile` | `{displayName?, locale?: "en"|"fa"}` -> `{user}` |
| POST | `/auth/2fa/setup` | `{password}` -> `{secret, otpauthUrl}` (pending 10 min) |
| POST | `/auth/2fa/enable` | `{code}` -> `{recoveryCodes:[8]}` (shown once) |
| POST | `/auth/2fa/disable` | `{password, code}`; 204 |

## Admin (role `admin` or `owner`; otherwise 401/403)

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/overview` | counts, `health:{database,cache}`, registration state, server info |
| GET | `/admin/referrals?limit&before` | newest first, `nextCursor` |
| POST | `/admin/referrals` | `{note?, maxUses 1-1000, expiresInDays 1-365|null, count 1-50}` -> 201 `{items}` |
| POST | `/admin/referrals/:id/revoke` | 204 |
| GET | `/admin/referrals/:id/uses` | who registered with it |
| GET | `/admin/users?q&limit&before` | search by username/display name |
| GET | `/admin/users/:id` | `{user, sessions}` |
| POST | `/admin/users/:id/disable` / `enable` | disable kills sessions immediately |
| POST | `/admin/users/:id/logout` | `{revoked: n}` |
| POST | `/admin/users/:id/reset-password` | `{code, expiresAt}` (code shown once) |
| POST | `/admin/users/:id/reset-2fa` | 204; also signs the user out |
| POST | `/admin/users/:id/role` | `{role:"admin"|"user"}`; owner only |
| GET | `/admin/audit?limit&before&action&actorId` | newest first by `seq` |
| GET | `/admin/audit/verify` | `{ok, checked, brokenAtSeq?}` |
| GET/PUT | `/admin/settings` | `{registrationEnabled}` |

Role rules: nobody can act on themselves destructively or on the owner; admins manage only normal users; only the owner manages admins/roles.

## Audit actions currently written

`setup.owner_created`, `user.register`, `auth.login`, `auth.password_changed`, `auth.password_reset_used`, `auth.2fa_enabled`, `auth.2fa_disabled`, `auth.recovery_code_used`, `referral.create`, `referral.revoke`, `user.disable`, `user.enable`, `user.force_logout`, `user.password_reset_issued`, `user.2fa_reset`, `user.role_change`, `settings.update`. Failed logins are deliberately not audited (log noise under attack); no secrets or IPs are stored.
