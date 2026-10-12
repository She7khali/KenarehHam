# Administrator guide

For the people who run a Kenareham server. (Installing it is in [INSTALL.md](INSTALL.md).)

## Roles

| Role | Can |
|---|---|
| **Owner** (the first account, made with the setup token) | everything; the only one who can manage administrators; cannot be deleted or disabled |
| **Administrator** | open the admin area: referral codes, members, servers, reports, audit log, settings |
| **Member** | use the chat; make servers only if an administrator allowed it |

Administrators **cannot read messages or files**. The one exception is a message a member *reported*: its text is copied into the report queue so an administrator can judge it.

## First day

1. Open `https://your-domain/setup`, enter the one-time token that setup printed (`./kenareham.sh token` shows it again while no owner exists), choose the owner's name and password. Turn on two-step sign-in (Account, Security).
2. **Save the master key** (`deploy/secrets/master_key`) somewhere safe and off the server.
3. Admin, Overview: check that Database and Cache say OK and that Backups say OK (setup makes the first backup).
4. Admin, Settings: decide on registration, file size, antivirus, notifications, direct-message rules, retention.
5. Admin, Referral codes: make codes for the first people.

## Bringing people in

Admin, **Referral codes**: create codes (one use, or many; an expiry; a note such as "for Ali's family"). Send the code or the link. Each code shows who used it. Revoke a code to stop it working. Registration can be closed completely in Settings.

A **server invite** (inside a server, "Invite people") is something else: it lets an existing member join a server. Referral codes are for joining the platform.

## Members

Admin, **Users**: search, open a person to see their sessions; **disable** (signs them out at once and blocks sign-in), **enable**, **sign out everywhere**, **reset password** (gives a one-time code to pass on), **reset two-step**, **can create servers**, **force antivirus scanning of their uploads**, change the role (owner only for administrators). People who deleted their own account show as *Deleted* and cannot be changed.

Forgot password: there is no email, so the person asks an administrator, who issues a **reset code** (valid for a limited time, usable once).

## Servers

Admin, **Servers**: every server with its owner, size and retention; **suspend** a server (everyone is removed from it live; data is kept) and un-suspend; require antivirus scanning for one server. Message content is not shown here either.

## Reports

Members can report a message. It appears under **Reports** with a copy of the text and who wrote and reported it. Resolve it with a note, and optionally delete the message or suspend its author. Every action is audited.

## Settings

| Setting | What it does |
|---|---|
| Registration | open or closed to new accounts (referral codes still needed when open) |
| Friends before direct messages | on: people must be friends first (default); off: sharing a server is enough |
| Push notifications | lets people get notifications while the app is closed (they pass through Google, Mozilla or Apple, encrypted, without names or text) |
| Voice room size | the most people in one voice room or call |
| Upload size | the largest file |
| Antivirus | scan every upload (needs `./kenareham.sh clamav on`) |
| Retention maximum | no server may keep messages longer than this many days; each server can choose less |

## Audit log

Admin, **Audit log** lists sign-ins, security changes and every administrator action, newest first, filterable. It is chained: `verify` detects any edit or deletion.

## Keeping it healthy

```bash
./kenareham.sh status          # are all services up?
./kenareham.sh doctor          # checks everything, including backups and known problems in the logs
./kenareham.sh update          # backup, new version, rebuild, wait until healthy
./kenareham.sh logs api        # follow a log
```

- **Backups:** see [BACKUPS.md](BACKUPS.md). Check the Overview card now and then; `backup-verify latest --deep` once a month.
- **Updates:** `./kenareham.sh update` takes a backup first. Operating system updates install automatically (without rebooting); reboot when convenient (`sudo reboot`; Kenareham starts again by itself).
- **Disk:** uploads and the database grow; `doctor` warns when disk space is low.
- **Voice not working:** the provider firewall must allow the voice ports ([INSTALL.md](INSTALL.md), Voice and video).

## When people leave

A person can delete their own account (Account, Security): they leave all servers and groups, their name and sign-in are erased, and their messages either stay as "Deleted user" or are erased too. People who own a server must delete it first. If a member must be removed against their will, **disable** them (and, if needed, delete the messages through a report).

## Load testing (optional)

Before opening the server to many people: `node scripts/loadtest.mjs --url https://your-domain --admin owner:PASSWORD --users 200 --duration 60` (details at the top of the script; it needs `GLOBAL_RATE_PER_MIN=100000` in `.env` for the test, because one machine looks like one address). It creates test accounts, chats, reports delivery times and deletes everything afterwards.
