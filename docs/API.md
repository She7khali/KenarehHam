# HTTP API reference (v0.4.0)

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

## Servers, channels, roles, invites (any signed-in user; server rights come from roles)

Non-members get 404 for everything below; `403 server_suspended` while a server is suspended. "Perm" = server permission needed (owner and Administrator always pass).

| Method | Path | Perm / notes |
|---|---|---|
| GET | `/me/servers` | servers I am in |
| POST | `/servers` | `{name, description?}`; needs `canCreateServers` (admins/owner always); max 10 owned for members |
| GET | `/servers/:id` | `{server, me:{permissions,isOwner,roleIds,highestPosition}, roles, channels[{...,permissions,lastMessageId,lastReadId}], memberCount}`; only channels I can view |
| PATCH / DELETE | `/servers/:id` | ManageServer / owner only (`{confirmName}` must equal the name) |
| POST | `/servers/:id/leave` | owner cannot leave |
| GET | `/servers/:id/members` | `{members:[{userId,username,displayName,nickname,roleIds,isOwner,joinedAt}]}` |
| GET | `/servers/:id/presence` | `{online:[userId]}` |
| POST | `/servers/:id/members/:userId/kick` / `ban` | KickMembers / BanMembers, must outrank target; ban takes `{reason?}` |
| GET | `/servers/:id/bans`, DELETE `/servers/:id/bans/:userId` | BanMembers |
| PUT | `/servers/:id/members/:userId/roles` | `{roleIds}`; ManageRoles, roles below mine only |
| POST | `/servers/:id/roles` | `{name,color?,permissions}`; ManageRoles; cannot grant what I lack |
| PATCH / DELETE | `/servers/:id/roles/:roleId` | ManageRoles; @everyone: permissions only, not deletable |
| PUT | `/servers/:id/roles/order` | `{roleIds}` every non-@everyone role, most senior first |
| POST | `/servers/:id/channels` | `{name,type:text|voice|category,topic?,parentId?}`; ManageChannels; text names are lower-cased with dashes |
| PATCH / DELETE | `/channels/:id` | ManageChannels (deleting a category keeps its children) |
| GET / PUT | `/channels/:id/overwrites` | ManageChannels; works on categories too (children inherit them, merged per bit); returns the channel's own rows only; `{targetType:role|member,targetId,allow,deny}` (decimal bit strings, must not overlap) |
| DELETE | `/channels/:id/overwrites/:targetType/:targetId` | ManageChannels |
| POST | `/servers/:id/invites` | CreateInvite; `{maxUses|null, expiresInHours|null}` -> `{code,...}` |
| GET | `/servers/:id/invites`, DELETE `/servers/:id/invites/:inviteId` | ManageServer (creator may revoke own) |
| GET | `/invites/:code` | preview `{server:{id,name,description},memberCount}` |
| POST | `/invites/:code/join` | `{serverId, alreadyMember}`; banned -> 403 `banned`; atomic use count |

### Messages

| Method | Path | Notes |
|---|---|---|
| GET | `/channels/:id/messages?before&limit<=100` | needs ViewChannel + ReadHistory; newest first `{items,hasMore}` |
| POST | `/channels/:id/messages` | `{content?, replyToId?, threadId?, attachmentIds?}`; content 0-4000 (needs content or an attachment); SendMessages (+AttachFiles, MentionEveryone as needed); 10 / 10 s per user |
| PATCH | `/messages/:id` | author only |
| DELETE | `/messages/:id` | author, or ManageMessages; hard delete |
| POST | `/channels/:id/read` | `{messageId}`; never moves backwards; clears the channel's mention count |
| PUT / DELETE | `/messages/:id/reactions/:emoji` | add/remove own reaction; max 20 distinct emoji per message; rate limited |
| POST | `/messages/:id/thread` | `{name?}` start a thread on a message; returns the thread |
| GET | `/threads/:id/messages?before&limit` | thread history, newest first |
| GET | `/servers/:id/search?q&channelId?&before?` | blind-index search over channels the caller can read; whole words, AND |
| POST | `/channels/:id/attachments` | multipart `file`; sniffed, scanned if required, re-encoded if image; max `uploadMaxMb` (platform, default 25); 10 pending per user; returns the attachment (attach it via `attachmentIds`) |
| GET | `/attachments/:id`, `/attachments/:id/thumb` | permission-checked download / thumbnail |
| DELETE | `/attachments/:id` | uploader discards an unattached upload |
| POST | `/messages/:id/report` | `{reason}`; 5/hour; not your own message |
| GET | `/me/servers` | now includes `unread` and `mentions` per server |

### Realtime (Socket.IO, path `/socket.io`, same session cookie, Origin must match)

Client -> server: `channel.subscribe {channelId}` (ack `{ok}`), `channel.unsubscribe {channelId}`, `typing {channelId}` (max 1 per 2 s; needs SendMessages).
Server -> client: `message.new|update` (message DTO), `message.delete {id,channelId,threadId?}`, `reaction.update` (delta: message, emoji, count, user, added), `mention` (to the mentioned user), `report.new` (to admins), `typing {channelId,userId}`, `presence {userId,online}`, `server.changed {serverId,what}` (what = server|channels|roles|members), `servers.changed` (my server list changed), `channel.unsubscribed {channelId}`.
More than 40 client events per 10 s disconnects the socket.

## Admin (role `admin` or `owner`; otherwise 401/403)

M3 additions: `GET /admin/reports`, `GET /admin/reports/:id` (decrypts that one message; audited), `POST /admin/reports/:id/resolve` (action: dismiss, delete, suspend or both), `PUT /admin/users/:id/force-scan`, `PUT /admin/servers/:id/scan`; `/admin/settings` gained `uploadMaxMb`, `scanUploads`, `retentionMaxDays` (null clears) and read-only `scannerAvailable`; overview gained `reports.open`.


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
| POST | `/admin/users/:id/can-create-servers` | `{value:boolean}`; normal members only (400 `not_needed` for admins) |
| GET | `/admin/servers` | `{servers:[{id,name,ownerName,members,suspended,createdAt}]}`, no message content |
| POST | `/admin/servers/:id/suspend` / `unsuspend` | suspended servers refuse all member actions; sockets are dropped |
| GET | `/admin/audit?limit&before&action&actorId` | newest first by `seq` |
| GET | `/admin/audit/verify` | `{ok, checked, brokenAtSeq?}` |
| GET/PUT | `/admin/settings` | `{registrationEnabled}` |

Role rules: nobody can act on themselves destructively or on the owner; admins manage only normal users; only the owner manages admins/roles.

## Audit actions currently written

`setup.owner_created`, `user.register`, `auth.login`, `auth.password_changed`, `auth.password_reset_used`, `auth.2fa_enabled`, `auth.2fa_disabled`, `auth.recovery_code_used`, `referral.create`, `referral.revoke`, `user.disable`, `user.enable`, `user.force_logout`, `user.password_reset_issued`, `user.2fa_reset`, `user.role_change`, `user.can_create_servers`, `server.create`, `server.delete`, `server.suspend`, `server.unsuspend`, `settings.update`. Failed logins are deliberately not audited (log noise under attack); no secrets or IPs are stored.
