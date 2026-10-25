# HTTP API reference (v1.5.0)

Base path `/api`. JSON in, JSON out. Errors: `{ "error": { "code": "snake_case", "message": "...", "issues"?: [{path,message}] } }`.
Authentication: session cookie (`__Host-kn_session` over HTTPS, `kn_session` in dev), `HttpOnly; Secure; SameSite=Strict`.
Unsafe methods (POST/PUT/PATCH/DELETE): an `Origin` header, if present, must equal `PUBLIC_ORIGIN`; `Sec-Fetch-Site: cross-site` is rejected (403 `bad_origin`).
Every response carries `Cache-Control: no-store`. Global limit: 600 requests/min/IP (429 `rate_limited`, `Retry-After`).

Source of truth: `apps/api/src/http/routes-*.ts`. Update this file when routes change.

**Every response carries `X-Request-Id`**, a short reference that is also written on every log line of the request (docs/LOGGING.md). An unexpected failure answers `500 {error:{code:"internal",message:"Something went wrong.",requestId}}`: the details (message, stack) are only in the server's `error` log, never in the answer.

## Public

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{status:"ok"}` or 503 `degraded` (checks DB + KV) |
| GET | `/public-config` | `{version, needsSetup, registrationEnabled}` |
| POST | `/client-log` | `{events:[{kind,message,name?,stack?,area?,data?}] (1 to 5), page?, version?}`; **no sign-in needed** (the sign-in page can break too); a browser reports a crashed screen, a refused microphone, a failed call. 204. Written to the `client` log (docs/LOGGING.md). 30 requests/min/IP (429), `kind` is one of `error rejection render voice api network info`, message at most 300 characters, stack 1500, `data` values are short strings, numbers or booleans |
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
| GET | `/me/e2ee` | `{identity: {publicKey, keyVersion, backup, createdAt} | null}`: my end-to-end public key and the locked backup of my private key |
| POST | `/me/e2ee` | first setup `{publicKey (base64, 65-byte P-256 point), backup: {v:1, kdf:"PBKDF2-SHA256", iterations 310000..5000000, salt, iv, ciphertext, kind:"recovery-key"|"passphrase"}}` -> 201 `{identity}`; 409 `e2ee_already_set_up`; 400 `e2ee_bad_key` / `e2ee_bad_backup`; audited `e2ee.setup` |
| POST | `/me/e2ee/reset` | `{password, publicKey, backup}`: new keys (lost recovery key); 401 wrong password (rate limited with the other re-authentications); raises `keyVersion`, marks every encrypted conversation of mine for a new key, emits `e2ee.changed`; audited `e2ee.reset` |
| POST | `/auth/2fa/setup` | `{password}` -> `{secret, otpauthUrl}` (pending 10 min) |
| POST | `/auth/2fa/enable` | `{code}` -> `{recoveryCodes:[8]}` (shown once) |
| POST | `/auth/2fa/disable` | `{password, code}`; 204 |

## Servers, channels, roles, invites (any signed-in user; server rights come from roles)

Non-members get 404 for everything below; `403 server_suspended` while a server is suspended. "Perm" = server permission needed (owner and Administrator always pass).

| Method | Path | Perm / notes |
|---|---|---|
| GET | `/me/servers` | servers I am in, each with `unread` (bool) and `mentions` (count) for the rail |
| POST | `/servers` | `{name, description?}`; needs `canCreateServers` (admins/owner always); max 10 owned for members |
| GET | `/servers/:id` | `{server, me:{permissions,isOwner,roleIds,highestPosition}, roles, channels[{...,permissions,lastMessageId,lastReadId,mentionCount}], memberCount, platformRetentionMaxDays}`; only channels I can view; server has `retentionDays` and `scanRequired` |
| PATCH / DELETE | `/servers/:id` | ManageServer (name, description, `retentionDays` capped by the platform maximum) / owner only (`{confirmName}` must equal the name) |
| POST | `/servers/:id/leave` | owner cannot leave |
| GET | `/servers/:id/members` | `{members:[{userId,username,displayName,nickname,roleIds,isOwner,joinedAt}]}` |
| PUT | `/servers/:id/me/nickname` | `{nickname: string | null}` my name in this server (trimmed, one line, max 32; empty or null = none) -> `{nickname}`; members only (404 otherwise); emits `server.changed` |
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

Message DTOs carry `pinnedAt` (null when not pinned) and, for polls, `poll: {options:[{text,votes}], multi, closesAt, closed, voters, myVotes}` (`myVotes` only in answers to the viewer; broadcasts carry it empty).

| Method | Path | Notes |
|---|---|---|
| GET | `/channels/:id/messages?before&limit<=100` | needs ViewChannel + ReadHistory; newest first `{items,hasMore}` |
| GET | `/channels/:id/pins` | pinned messages, latest pinned first (at most 50); needs ReadHistory |
| PUT / DELETE | `/messages/:id/pin` | pin / unpin -> the message; servers: ManageMessages (403 otherwise), conversations: any participant; 400 `pin_thread_message` for thread replies; 409 `too_many_pins` above 50; 30 / minute; broadcasts `message.update` |
| PUT | `/messages/:id/vote` | `{options:[index]}` replaces my answers (empty = take my vote back) -> the message with `poll.myVotes`; 400 `not_a_poll`, `poll_option`, `poll_single`; 409 `poll_closed`; 30 / minute; broadcasts `message.update` (counts only) |
| POST | `/messages/:id/poll/close` | the poll's author or ManageMessages; closes voting now |
| POST | `/channels/:id/messages` | `{content?, e2ee?: {epoch, ciphertext}, replyToId?, threadId?, attachmentIds?, poll?: {options:[2..10 strings of 1-100 chars], multi?, hours?: 1..168 | null}}`; a poll's `content` is its question (max 300 chars; 400 `poll_options`, `poll_options_duplicate`, `poll_question_too_long`, `poll_hours`, `poll_no_files`, `e2ee_no_polls`); in an end-to-end encrypted conversation only `e2ee` (400 `e2ee_required` with content, `e2ee_no_files`, `e2ee_bad_message`; 409 `e2ee_rotate_needed` while a new key is due, `e2ee_epoch_moved` for an old key); elsewhere `e2ee` is 400 `not_e2ee`. Encrypted messages come back with `content: ""` and `e2ee`, a reply quote of one with `snippet: ""` and `e2ee: true`; content up to 4000 chars (needs content or an attachment; the route accepts a larger body and the service rejects it with `message_too_long`); SendMessages (+AttachFiles, MentionEveryone as needed); 10 / 10 s per user |
| PATCH | `/messages/:id` | author only; `{content}` or, in an end-to-end encrypted conversation, `{e2ee}` (same rules as sending); polls cannot be edited (400 `poll_no_edit`) |
| DELETE | `/messages/:id` | author, or ManageMessages; hard delete |
| POST | `/channels/:id/read` | `{messageId}`; never moves backwards; clears the channel's mention count |
| PUT / DELETE | `/messages/:id/reactions/:emoji` | add/remove own reaction; max 20 distinct emoji per message; rate limited |
| POST | `/messages/:id/thread` | `{name?}` start a thread on a message; returns the thread |
| GET | `/threads/:id/messages?before&limit` | thread history, newest first |
| GET | `/servers/:id/search?q&channelId?&before?` | blind-index search over channels the caller can read; whole words, AND |
| POST | `/channels/:id/attachments` | multipart `file`; sniffed, scanned if required, re-encoded if image; max `uploadMaxMb` (platform, default 25); 10 pending per user; returns the attachment (attach it via `attachmentIds`) |
| GET | `/attachments/:id`, `/attachments/:id/thumb` | permission-checked download / thumbnail |
| DELETE | `/attachments/:id` | uploader discards an unattached upload |
| POST | `/messages/:id/report` | `{category, reason?, content?}` (`content`, max 4000: for an end-to-end encrypted message the text the reporter's app shows, required there (400 `e2ee_report_needs_text`), stored with `supplied: true`) (category: `spam harassment hate sexual violence impersonation illegal other`, default `other`; reason max 300); 201; 5/hour per user; one report per (message, reporter); not your own message |
| POST | `/users/:id/report` | `{category, reason?, serverId?}`; report a **person**: only someone you share a server or a conversation with, or a friend (everybody else: 404 `user_not_found`, the same as an unknown id); not yourself (400 `cannot_report_self`); `serverId` is kept for context only when both of you are in it; one open report per person (409 `already_reported_user`, possible again once handled); 5/hour. Only the names are copied (sealed), no messages. Goes to platform administrators only |
| POST | `/servers/:id/report` | `{category, reason?}`; report a **server** you are a member of (404 otherwise); not your own (400 `cannot_report_own_server`); one open report each (409 `already_reported_server`); 3/hour. Goes to platform administrators only, never to the server's moderators |
| GET | `/me/reports?before&limit` | my reports: `{items:[{id,target,category,reason,status,createdAt,resolvedAt,person,username,serverName,place,channelName}], nextCursor}`; status `open|dismissed|actioned|withdrawn`; never the moderator's note, who handled it, or the reported text |
| DELETE | `/me/reports/:id` | withdraw my own open report (204); 404 for someone else's, 409 when already handled; audited `report.withdraw` |

### Direct messages (any signed-in user; you must be a participant, otherwise 404)

A conversation is also a channel: message, reaction, attachment, read and report routes above work with its id. Not available there: threads (403), @everyone (plain text), deleting other people's messages (403).

| Method | Path | Notes |
|---|---|---|
| GET | `/dms` | `{dms:[Dm]}` open conversations, latest activity first. Dm: `{id, type:"dm"|"group_dm", name (group only), encryptionMode, ownerId, participants:[{id,username,displayName}], lastMessageId, lastReadId, unread (cap 99), createdAt}` |
| GET | `/dms/:id` | one conversation (also when you closed it) |
| POST | `/dms` | 1:1: `{userId}` finds or creates, re-opens for you; group: `{memberIds:[2..9], name?}`; optional `encryption` ("server" default, or "e2ee": everybody must have set up keys, else 409 `e2ee_not_ready`; an e2ee 1:1 is a separate conversation from the standard one; it is born with epoch 0 and needs its first key from `/dms/:id/e2ee/rotate`). 201. Errors: 403 `dm_unavailable` (same for every reason, including "not friends" when `dmRequiresFriends` is on), 400 `dm_self`, `group_too_small`, `group_too_big`. 20 new conversations / hour |
| PATCH | `/dms/:id` | `{name}` group owner only (403 `not_group_owner`) |
| POST | `/dms/:id/participants` | `{memberIds}` group owner only; each must be messageable by you; max 10 people |
| DELETE | `/dms/:id/participants/:userId` | group owner removes someone (400 `use_leave` for yourself); they stop receiving messages at once |
| POST | `/dms/:id/leave` | group only (400 `not_a_group` for 1:1); last person leaving deletes it |
| POST | `/dms/:id/hide` | close for yourself only; a new message brings it back |
| GET | `/dms/:id/search?q&before&limit` | whole-word search in that conversation (400 `e2ee_no_search` in an encrypted one) |
| GET | `/dms/:id/e2ee` | encrypted conversation only (400 `not_e2ee`): `{epoch, rotationNeeded, keys:[my wrapped keys {epoch, wrapped, wrapperId, wrapperPublicKey, recipientKeyVersion}], members:[{userId, publicKey|null, keyVersion|null}]}` |
| POST | `/dms/:id/e2ee/rotate` | `{epoch: current+1, keys:[{recipientId, recipientKeyVersion, wrapped}]}`, one per current person and for their current key: 400 `e2ee_keys_incomplete` / `e2ee_bad_key`, 409 `e2ee_keys_outdated`, `e2ee_not_ready`, `e2ee_epoch_moved` (someone else was first; atomic); 30 / 10 min; emits `e2ee.changed` |
| GET | `/e2ee/keys?ids=a,b` | public keys `{keys:[{userId, publicKey, keyVersion}]}` of up to 20 people you share a server or conversation with or are friends with (others are left out) |
| GET | `/friends` | `{friends, incoming, outgoing: [{id,username,displayName}], dmRequiresFriends}`; incoming = people who asked you, outgoing = people you asked |
| POST | `/friends/requests` | `{userId}` -> 201 `{status:"pending"|"friends"}`. Needs a shared server and no block; asking someone who already asked you accepts; idempotent. 403 `friend_unavailable` (same for every reason), 400 `friend_self`; 20 / hour |
| POST | `/friends/requests/:id/accept` | accept the request from user :id; 204, 400 `no_request` |
| DELETE | `/friends/requests/:id` | decline a request you received or cancel one you sent; 204 even when there is none |
| DELETE | `/friends/:id` | remove a friend (existing conversations stay); 204 |
| GET | `/people?q=` | up to 20 people who share a server with you (username prefix or display-name substring), never yourself or blocked people, each with `relation` ("none", "friends", "pending_out", "pending_in"); 60 / minute |
| GET | `/me/blocks` | `{blocked:[{id,username,displayName}]}` |
| PUT / DELETE | `/me/blocks/:id` | block (idempotent, 204; 400 `block_self`, 404 `user_not_found`; 30 / hour) / unblock |

### Voice and video (any signed-in user; 503 `voice_unavailable` when no LiveKit is configured)

| Method | Path | Notes |
|---|---|---|
| GET | `/voice/config` | `{enabled, maxParticipants, shareLimit: {resolution: "720"|"1080"|"1440"|"max", fps}}` |
| POST | `/voice/join` | `{channelId}` (a server voice channel or a DM / group conversation) -> `{token, url, room, channelId, canSpeak, canVideo, serverMuted, maxParticipants}`. The token lasts 6 h and carries exactly the member's rights. Needs Connect (server channels); 404 for hidden channels and strangers; 403 `dm_unavailable` for a blocked 1:1; 409 `voice_full`; 30 / minute. Joining leaves any other room you were in. The first person in an empty DM call rings the others |
| POST | `/voice/heartbeat` | `{channelId, muted, deafened, video, screen, shareKbps? (0-20000, the share's bitrate; only counted while screen is on)}` every ~20 s -> `{serverMuted, canSpeak, canVideo}`; 410 `not_in_voice` when your presence expired or you were removed (join again) |
| POST | `/voice/leave` | leave whatever room you are in; 204 |
| GET | `/voice/rooms/:id` | `{participants:[{id,username,displayName,muted,deafened,video,screen,serverMuted,joinedAt}], maxParticipants}` for a voice channel you can see or a conversation you are in |
| GET | `/servers/:id/voice` | `{channels:{<channelId>:[participants]}}` only channels you can see, only non-empty ones |
| POST | `/voice/:id/participants/:userId/mute` | `{muted}` MuteMembers and a higher role than the target; takes away / gives back the microphone; 204; audited |
| POST | `/voice/:id/participants/:userId/disconnect` | same rules; 204; audited |

### Brand, announcement and server hand-over (any signed-in user)

`GET /public-config` (no login) includes `brand:{name, welcome, logoVersion|null}`; `GET /brand/logo` (no login) returns the WebP or 404; `GET /announcement` (login) returns `{announcement: {id,text,level,createdAt,expiresAt}|null}`. `POST /servers/:id/transfer` `{userId, confirmName}` -> 204 (server owner or platform administrator; 403 for other members, 404 for strangers, 400 `name_mismatch` / `already_owner` / `not_a_member`, 403 `server_limit`); audited `server.transfer`.

### Reports of one server (members with ManageMessages; 403 otherwise, 404 for strangers)

`GET /servers/:id/reports?status&before&limit` (metadata only; **message reports from this server only**: person and server reports never reach a server's moderators, also not when the person was reported from this server), `GET /servers/:id/reports/:rid` (decrypts that one message; audited `report.view`), `POST /servers/:id/reports/:rid/resolve` `{action: dismiss|delete_message, note?}` (400 `moderator_action` for anything else, 403 `own_report` for a report about your own message or one you filed, 404 for a report of another server).

### Account deletion (any signed-in user)

`POST /auth/delete-account` `{password, code?, deleteMessages}` -> 204 and the session cookie is cleared. 400 `invalid_code` when two-step is on and the code is missing or wrong; 401 `invalid_credentials`; 403 `owner_cannot_delete` (the platform owner); 409 `owns_servers`; 429 after 10 attempts in 15 minutes (shared with change password and two-step setup/disable). The user row becomes an empty "Deleted user" (`status: "deleted"`); with `deleteMessages` every message and file the person wrote is hard-deleted. Admin views show such users read-only (`/admin/users/:id` works, every action returns 400 `user_deleted`).

### Push notifications and notification settings (any signed-in user)

| Route | What it does |
|---|---|
| `GET /push/config` | `{enabled, publicKey}`: is push on for this server (admin switch `pushEnabled`) and the VAPID public key the browser subscribes with |
| `POST /push/subscribe` | `{endpoint, keys:{p256dh,auth}, lang}` -> 204. The endpoint must be an HTTPS URL on a browser maker's push service (otherwise 400 `invalid_push_endpoint`); one row per browser, tied to this login session, at most 10 per person; 30 per hour |
| `POST /push/unsubscribe` | `{endpoint}` -> 204 (own subscriptions only) |
| `POST /push/test` | sends one test notification to this person's devices -> `{sent}`; 5 per minute |
| `GET /me/notifications` | `{dm, mention, call, friend, devices}` |
| `PUT /me/notifications` | any of `{dm, mention, call, friend}` booleans -> the same shape |

Push payloads (encrypted for the browser) are `{kind, title:"Kenareham", body, url, tag}` with a fixed phrase per kind in the language of the subscription; never names or message text. Admin: `PUT /admin/settings {pushEnabled}`.

### Realtime (Socket.IO, path `/socket.io`, same session cookie, Origin must match)

Client -> server: `visibility {visible}` (is the tab in front; push notifications are skipped while it is), `channel.subscribe {channelId}` (ack `{ok}`), `channel.unsubscribe {channelId}`, `typing {channelId}` (max 1 per 2 s; needs SendMessages).
Server -> client: `message.new|update` (message DTO), `message.delete {id,channelId,threadId?}`, `reaction.update {messageId,channelId,emoji,userId,added}`, `mention` (to the mentioned user), `report.new {id,serverId}` and `report.resolved {id}` (to admins only), `dm.activity {channelId,messageId,authorId}` (to every participant of a conversation that got a message, subscribed or not), `dm.changed {channelId}` (conversation created, renamed, people changed), `e2ee.changed {channelId}` (to the conversation's room: a new key was made or someone's key was reset), `friend.changed {}` (a request or friendship involving you changed), `voice.changed {channelId}` (to the server room: someone joined, left or changed state in that voice channel; re-read `/servers/:id/voice`), `call.changed {channelId}` and `call.incoming {channelId, from:{id,displayName,username}}` (to the participants of a conversation), `typing {channelId,userId}`, `presence {userId,online}`, `server.changed {serverId,what}` (what = server|channels|roles|members), `servers.changed` (my server list changed), `channel.unsubscribed {channelId}`.
More than 40 client events per 10 s disconnects the socket.

## Admin (role `admin` or `owner`; otherwise 401/403)


| Method | Path | Notes |
|---|---|---|
| GET | `/admin/overview` | counts, `health:{database,cache}`, `reports:{open}`, registration state, `backup:{configured,known,ok,at,ageHours,message,dir,bytes,copyError,scheduled,keep}` (read from `deploy/status/backup.json`), server info |
| GET | `/admin/storage` | `{database:{bytes|null}, uploads:{files,bytes}, messages, disk:{totalBytes,freeBytes}|null, topServers:[{id,name,files,bytes,messages}], directMessages:{files,bytes,messages}}`; cached 30 s; counts and sizes only |
| GET | `/admin/activity` | `{onlineNow, voice:{rooms,people,calls,screens,cameras,shareOutMbps}, days:[{day,messages,newAccounts}] (14 days), totals}`; `shareOutMbps` = each sharer's reported bitrate x the other people in the room (an estimate) |
| GET | `/admin/security` | `{accounts:{active,withTwoFactor,disabled}, adminsWithoutTwoFactor:[{id,username,role}], failedSignIns:[{day,count}] (7 days, totals only), newAccountsWeek, registrationOpen, backup}` |
| POST | `/admin/owner/transfer` | `{userId, password, code?}`: the owner hands the platform over (owner only; 401/400 on a wrong password or code; 400 `already_owner`, `user_not_active`); audited `owner.transfer` |
| POST | `/admin/users/bulk` | `{ids (1-100), action: disable|enable|logout}` -> `{done, skipped}`; accounts the actor may not manage are skipped |
| POST | `/admin/referrals/bulk-revoke` | `{ids (1-200)}` -> `{done, skipped}` |
| PUT | `/admin/brand` | owner only; `{name? (1-40), welcome? (0-300)}` -> the brand |
| POST / DELETE | `/admin/brand/logo` | owner only; multipart `file` (PNG/JPEG/WebP/GIF, 2 MB) is re-encoded to a 256 px WebP (400 `logo_type`, 413 `logo_too_large`) / removes it |
| PUT / DELETE | `/admin/announcement` | `{text (1-500), level: info|warning, expiresInHours?: 1-720|null}` / removes it; live event `announcement.changed` to every socket |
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
| GET | `/admin/servers` | `{servers:[{id,name,ownerId,ownerName,members,suspended,scanRequired,retentionDays,createdAt}]}`, no message content |
| POST | `/admin/servers/:id/suspend` / `unsuspend` | suspended servers refuse all member actions; sockets are dropped |
| GET | `/admin/audit?limit&before&action&actorId` | newest first by `seq` |
| GET | `/admin/audit/verify` | `{ok, checked, brokenAtSeq?}` |
| POST | `/admin/users/:id/force-scan` | `{value:boolean}`; every upload by that user is scanned; 204 |
| POST | `/admin/servers/:id/scan` | `{value:boolean}`; require scans for that server's uploads; 204 |
| GET | `/admin/reports?status=open|resolved|all&target=message|user|server&category&serverId&personId&before&limit` | metadata only (no message text); each item has `target`, `category`, `status`, `author` (the person the report is about; for a server report its owner), and for message reports `kind` ("channel", "dm", "group_dm") and `channelName`. `personId` = every report about that person |
| GET | `/admin/reports/count` | `{open}` (all kinds), for the menu badge |
| GET | `/admin/reports/:id` | the sealed snapshot (message: text, attachments, place; person: names, account date, server; server: name, owner, members), `otherReports` (about the same thing), `history {total,open,actioned}` (about the same person), `actions` (what fits this report); **audited** (`report.view`) |
| POST | `/admin/reports/:id/resolve` | `{action, note?}`; message: `dismiss|delete_message|suspend_author|delete_and_suspend`; person: `dismiss|suspend_author`; server: `dismiss|suspend_server` (400 `invalid_action` otherwise); every open report about the same message, person or server is closed together; 204; audited |
| GET | `/admin/users/:id/reports` | `{total, open, actioned}`: how often this person was reported (withdrawn reports not counted) |
| GET | `/admin/stats?days=7|30|90|365` | statistics (counts and sizes only): `days[]` per UTC day (`messages`, `activePeople`, `newAccounts`, `newServers`, `reports`, and from the daily snapshot `accounts`, `peakOnline`, `peakVoice`, `dbBytes`, `fileBytes` or null), `totals`, `previous` (the period before), `now`, `topServers`, `directMessages`, `retentionDays`; cached 60 s; 400 for other ranges |
| GET | `/admin/stats.csv?days=…` | the same per day as a CSV download (`kenareham-statistics-<from>-to-<to>.csv`) |
| GET/PUT | `/admin/settings` | `{registrationEnabled, uploadMaxMb (default 25), scanUploads, dmRequiresFriends (default true), voiceMaxParticipants (2-100, default 25), shareMaxResolution ("720"|"1080"|"1440"|"max", default "max"), shareMaxFps (5|15|24|30|60, default 60), retentionMaxDays (null = no ceiling), scannerAvailable and voiceAvailable (read-only)}`; PUT takes any subset, `null` clears `retentionMaxDays` |

Role rules: nobody can act on themselves destructively or on the owner; admins manage only normal users; only the owner manages admins/roles.

## Audit actions currently written

`setup.owner_created`, `user.register`, `auth.login`, `auth.password_changed`, `auth.password_reset_used`, `auth.2fa_enabled`, `auth.2fa_disabled`, `auth.recovery_code_used`, `referral.create`, `referral.revoke`, `user.disable`, `user.enable`, `user.force_logout`, `user.password_reset_issued`, `user.2fa_reset`, `user.role_change`, `user.can_create_servers`, `user.force_scan`, `server.create`, `server.delete`, `server.suspend`, `server.unsuspend`, `server.scan_policy`, `settings.update`, `report.create` (meta: target, category), `report.view`, `report.resolve` (meta: action, target), `report.withdraw`, `voice.mute`, `voice.unmute`, `voice.disconnect`, `upload.blocked` (infected file or scanner outage on a required scan), `retention.purge`. Failed logins are deliberately not audited (log noise under attack); no secrets or IPs are stored.
