# Backups and restore

A server that cannot be restored is a data-safety failure too. Kenareham makes an **encrypted backup every day** and can restore it, on the same server or a new one.

## What a backup contains

A backup is a folder in `./backups/` named `kenareham-YYYYMMDD-HHMMSS`:

| File | Content |
|---|---|
| `database.sql.gz.knb` | the whole database (accounts, servers, messages, settings, audit log) |
| `uploads.tar.knb` | every uploaded file |
| `meta.json` | when it was made, the version, sizes and checksums (nothing secret) |

Both data files are encrypted with **AES-256-GCM**. The key is derived from `deploy/secrets/master_key`, the same key that already protects the messages and files inside the database. So **a backup can only be opened with the master key, and nothing else is needed to open it.** Every part of the file is authenticated: a changed, reordered or cut-off backup is refused, never half-restored. Nothing unencrypted is ever written to disk while a backup is made.

**Not in a backup (on purpose):** `deploy/secrets/*` (keep `master_key` safe yourself, see below), `.env`, the Redis data (sessions only: everybody signs in again after a restore), and the certificates stored by Caddy.

## The one thing to keep safe: the master key

`deploy/secrets/master_key` is 64 hex characters. **Copy it to a password manager or a printed sheet in a safe place, away from the server, today.** Without it neither the database nor any backup can be read, and it cannot be recovered. With it, any backup can be restored on any server.

## Turning it on and checking it

`./setup-server.sh` turns on the daily backup (at about 03:15, keeping the newest 14) and makes a first backup right away to prove that everything works. For an older installation:

```bash
./kenareham.sh backup-schedule on          # daily at 03:15 (or: on 04:30)
./kenareham.sh backup                      # one now
./kenareham.sh backup-list                 # what exists
./kenareham.sh backup-schedule status
```

The admin dashboard, Overview, shows the last backup (when, how big, did it work, is the daily schedule on) and turns yellow after 36 hours without one. `./kenareham.sh doctor` checks the same.

How many to keep: set `BACKUP_KEEP=30` in `.env`.

## Copy the backups to another machine

A backup on the same disk does not survive losing the server. Copy them somewhere else, encrypted already, so any storage will do (another server, a NAS, a cloud drive):

- **Automatically:** put `BACKUP_COPY_TO=user@other-machine:/srv/kenareham-backups` in `.env`. After every backup the new folder is copied with `rsync` over SSH (the server's root user needs an SSH key that may log in there: `sudo ssh-keygen`, then `sudo ssh-copy-id user@other-machine`, and `rsync` installed on both). A failed copy shows up in the admin Overview and in `doctor`.
- **By hand or with any tool you like:** copy the folders from `./backups/` (`scp -r`, `rclone`, a USB stick).

## Check a backup is good (do this, it takes a minute)

```bash
./kenareham.sh backup-verify latest         # decrypts everything and checks it: files, checksums, gzip, tar
./kenareham.sh backup-verify latest --deep  # also REHEARSES a restore into a scratch database and removes it
```

`--deep` is the restore drill. Run it after the first backup and then about once a month; it never touches the live database.

## Restore on the same server

```bash
./kenareham.sh backup-list
./kenareham.sh restore kenareham-20261012-031500
```

It checks the backup first (and refuses a damaged one or one from a newer Kenareham), asks you to type `RESTORE`, **saves the current state as a `...-before-restore` backup**, stops the API, recreates the database, loads it, restores the files, signs everybody out and starts again. Everything written after the backup is lost.

## Restore on a NEW server (the server is gone)

1. Install Kenareham on the new server as usual, **with the saved master key**, but do not start it yet:
   ```bash
   scp saved-master-key.txt you@new-server:~
   sudo ./setup-server.sh --domain chat.example.com --master-key-file ~/saved-master-key.txt --no-start
   ```
2. Copy the backup folder into `./backups/` on the new server.
3. Start Kenareham (it starts empty), then restore:
   ```bash
   sudo ./kenareham.sh up
   sudo ./kenareham.sh restore kenareham-20261012-031500 --no-safety
   ```
4. Check `https://your-domain`, sign in, `./kenareham.sh doctor`.

Point the domain's DNS at the new server first (public mode). In LAN mode the new server makes a **new internal certificate authority**: every device has to trust the new root certificate again (`./kenareham.sh ca`).

## If something goes wrong

| Message | Meaning |
|---|---|
| "cannot be decrypted (wrong master key, or the file is damaged)" | not this server's master key, or the file changed. Try the saved key. |
| "does not match its checksum" | the file was damaged after the backup (disk, copy). Use another backup. |
| "made by a newer Kenareham" | update Kenareham first (`./kenareham.sh update`), then restore. |
| "The database dump is empty" | the database is broken; nothing was kept. `./kenareham.sh diagnose`. |
| backup fails with the API stopped | start Kenareham first (`./kenareham.sh up`); the database must run. |

## How big and how long

A backup is roughly the size of the database (compressed) plus the uploaded files. Expect seconds to a few minutes; it runs at low priority. Plan disk space for `BACKUP_KEEP` times that.

## Status of this feature

The encryption format is covered by automated tests (round trips, every kind of tampering, truncation, wrong key). The scripts were exercised against a simulated Docker host (43 checks: backup, damage detection, retention, restore order, refusing bad input, deep verify, update). **The first run on a real server is still to be done by you:** run `./kenareham.sh backup`, `backup-verify latest --deep` and one real `restore` on a test server before relying on it (see docs/STATUS.md).
