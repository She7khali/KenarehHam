# Administrator guide

For the people who run a Kenareham server. (Installing it is in [INSTALL.md](INSTALL.md).)

## Roles

| Role | Can |
|---|---|
| **Owner** (the first account, made with the setup token) | everything; the only one who can manage administrators, change the site name and logo and hand the platform over; cannot be deleted or disabled |
| **Administrator** | open the admin area: referral codes, members, servers, reports, audit log, settings |
| **Member** | use the chat; make servers only if an administrator allowed it |

Administrators **cannot read messages or files**. The one exception is a message a member *reported*: its text is copied into the report queue so an administrator (and, for a message in a server, that server's moderators) can judge it.

Members can also start **private conversations** (end-to-end encrypted, Account, Security first). Nobody on the server can read those, including you with root access. What that means for you: you cannot help someone who lost their recovery key get their messages back (they reset their keys and lose access to earlier private messages); a report of a private message shows the text the reporter's app sent, marked as unverifiable, because the server cannot check it; and private conversations have no files and no search.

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

Members can report three things, from any device (the **⋯** button on a message, or a long press on a phone):

- **a message** (also its author, from the same menu). Members who can manage messages in a server see that server's message reports too (Server settings, Reports) and can dismiss them or delete the message; suspending an account stays with administrators, and nobody judges a report about their own message.
- **a person** (from their profile, from a 1:1 conversation, or from the message menu). Only names are sent, no messages. Administrators only.
- **a server** (server menu, "Report server"). Administrators only, never the server's own moderators.

Each report has a reason from a short list (spam, harassment, hate, sexual content, violence or threats, pretending to be someone, illegal, something else) and optional details.

Admin, **Reports**: the queue, with filters for kind, reason and person; the number of open reports also shows on your account button and in its menu. Opening a report shows what was reported (and is audited), how often that person was reported before, and the actions that fit: for a message dismiss, delete it, suspend its author or both; for a person dismiss or suspend the account; for a server dismiss or suspend the server. Every open report about the same thing is closed together. The Users page shows how often a person was reported, with a link to those reports.

Members see their own reports under **Account, My reports**: what they reported, when, and whether action was taken (not your note, not who handled it). They can withdraw an open report.

## Statistics

Admin, **Statistics**: for 7 days, 30 days, 90 days or a year, how many messages were sent, how many people wrote, new accounts and servers, reports, the most people online at once and the storage used, each compared with the period before, as charts (point at a column or use the arrow keys for its value) and as a table of every day. **Download as spreadsheet** gives the same as a CSV file. Only counts and sizes, never names of people or text. "Online at once" and storage start on the day you installed 1.3.0.

## Overview: capacity and activity

The Overview shows **Activity** (people online, people in voice, messages today and this week, new accounts, a 14-day chart) and **Storage and capacity** (disk, database, files, the servers that take the most room). It turns yellow at 75% and red at 90% of the disk: free space or add disk before uploads and backups start failing. Only counts and sizes are shown, never names or text.

## Security page

A checklist of what to fix first (administrators without two-step sign-in, no recent backup, registration left open), how many accounts use two-step sign-in, and failed sign-ins per day (a daily total only). A sudden jump means somebody is guessing passwords; the sign-in limits already stop them.

## Site: name, logo, welcome text, announcement

The **owner** sets the server's name (shown on the sign-in pages and in the tab title), a welcome text under the sign-in form (for example the rules, or who to ask for a referral code) and a logo (any PNG, JPEG, WebP or GIF up to 2 MB; the server shrinks it and stores only a clean copy). The installed-app name stays "Kenareham".

Any administrator can publish one **announcement** (information or warning, with an optional "hide after N hours"). Everybody who is signed in sees it at once until they close it; a new announcement replaces the old.

## Handing things over

- **The platform:** Security page, "Hand over the platform". The person you choose becomes the owner, you become an administrator. It asks for your password (and authenticator code) because you cannot undo it yourself.
- **A server:** the server owner uses Server settings, Overview, "Hand over this server"; an administrator can do it for a server whose owner is gone (Servers page, "Hand over"). The new owner must be an active member. This is also what a server owner does before deleting their own account.

## Several at once

Users page: tick people, then disable, enable or sign them out together (people you may not manage cannot be ticked). Referral codes page: tick codes and revoke them together.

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

## When something goes wrong

Every unexpected error is written to the server's logs with a **reference** (8 characters, for example `3fa9c01b`). People see it too: *"Something went wrong on the server. (Reference: 3fa9c01b)"*, or on a crashed screen under "Something went wrong". Ask for it, then:

```bash
./kenareham.sh log find 3fa9c01b   # everything that happened in that request, from every log
./kenareham.sh log error 50        # the latest unexpected errors
./kenareham.sh report              # one block of text for a bug report: copy it and send it with what happened
```

There is one log file per kind of event (`auth`, `security`, `error`, `voice`, `client`, ...): see [LOGGING.md](LOGGING.md). `doctor` counts the errors of the last 24 hours. For a member who has trouble with sound or notifications, tell them to open **Account, Help**: *Check microphone* says whether the browser allows it, and *Copy diagnostics* gives you a block with their browser, permissions and the latest problems (no messages, no names).

## Movie nights and bandwidth

Every person watching a screen share downloads it from your server. Admin, Settings, Screen sharing sets the highest resolution and frame rate people may share (the app offers nothing above it); Admin, Overview shows an estimate of what screen shares make the server send right now. As a rule of thumb, 1080p at 30 frames per second is about 5 Mbit/s for each viewer. Polls are anonymous to everybody, you included: you see counts, not who voted.

## When people leave

A person can delete their own account (Account, Security): they leave all servers and groups, their name and sign-in are erased, and their messages either stay as "Deleted user" or are erased too. People who own a server must delete it first. If a member must be removed against their will, **disable** them (and, if needed, delete the messages through a report).

## Load testing (optional)

Before opening the server to many people: `node scripts/loadtest.mjs --url https://your-domain --admin owner:PASSWORD --users 200 --duration 60` (details at the top of the script; it needs `GLOBAL_RATE_PER_MIN=100000` in `.env` for the test, because one machine looks like one address). It creates test accounts, chats, reports delivery times and deletes everything afterwards.
