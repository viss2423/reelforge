# Windows host scripts

Run ReelForge automatically on an always-on Windows PC or laptop and make it reachable from
phones on your home network.

## Install autostart

From an **elevated** PowerShell (Run as administrator) in the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -StartNow
```

What it does:

| Step         | Details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Launcher     | Writes `<data>\autostart\reelforge.cmd`, which sets `NODE_ENV=production`, `REELFORGE_DATA`, the ports and `MDNS`, runs `node src\index.ts` from the release `<data>\app` points to (else the checkout), relaunches at once after a planned restart (exit 75) and 3 s after a crash. Updates mostly do without it: the server is run by a small keeper process, which starts the next version before the last one stops (`apps/server/src/keeper.ts`). A clean exit (shutdown, Ctrl+C) stops the loop. |
| Startup task | Scheduled Task **ReelForge** for your user, at logon (or at boot with `-AtStartup`), hidden (`conhost --headless`), no run-time limit, keeps running on battery, restarts on failure, one instance only.                                                                                                                                                                                                                                                                                               |
| Firewall     | Inbound TCP rules for the HTTP (8080) and HTTPS (8443) ports, **Private profile only**, in the rule group **ReelForge** (plus UDP 5353 with `-Mdns`).                                                                                                                                                                                                                                                                                                                                                  |
| Summary      | Prints the LAN URLs to open on your phone.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Options:

| Parameter          | Default                                             | Meaning                                                                      |
| ------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------- |
| `-DataDir <path>`  | `$env:REELFORGE_DATA` or `%USERPROFILE%\.reelforge` | Projects, media, exports, certificates, logs                                 |
| `-HttpPort <n>`    | `8080`                                              | Pairing landing page + CA download; redirects everything else                |
| `-HttpsPort <n>`   | `8443`                                              | The app and API                                                              |
| `-NodePath <path>` | `node.exe` on `PATH`                                | Node.js 26+                                                                  |
| `-RepoRoot <path>` | two levels above the script                         | Repository checkout to run                                                   |
| `-Mdns`            | off                                                 | Answer `reelforge.local` over mDNS (`https://reelforge.local:8443`)          |
| `-StartNow`        | off                                                 | Start the task immediately instead of at next logon                          |
| `-AtStartup`       | off                                                 | Start at boot, logged on or not (S4U) - survives overnight reboots           |
| `-WithUpdater`     | off                                                 | Tasks ReelForge-Update (5 min: watchdog + updates), ReelForge-Backup (03:30) |
| `-NtfyTopic <t>`   |                                                     | Push deploy / rollback / outage notices to ntfy.sh/<t>                       |
| `-WhatIf`          |                                                     | Show what would change; works without elevation                              |
| `-User <dom\user>` | current user                                        | Account the tasks run as (when elevating with another admin's credentials)   |
| `-SkipFirewall`    | off                                                 | No firewall rules, so no elevation needed: logon task, updater and backups   |

**Standard user on a managed PC** (school or work laptop): if elevating asks for another
account's password, the elevated shell runs as that account, and device policy may refuse
the at-boot (S4U) task ("Access is denied"). Install for your own account without elevation
instead; the app then starts at logon, with the updater and nightly backups:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -SkipFirewall -WithUpdater -StartNow
```

Logs go to `<data>\logs\server.log` (JSON lines; the previous 10 MB are kept in
`server.log.1`). Manage the task with `Start-ScheduledTask ReelForge` /
`Stop-ScheduledTask ReelForge` or Task Scheduler.

### First connection from a phone

1. Join the same Wi-Fi, open the `http://<pc-ip>:8080` URL the script printed.
2. Download and install the certificate (instructions for Android and iOS are on the page).
   This is a local CA generated on your PC; it lets the app use HTTPS, which is required to
   install it as an app.
3. Tap **Open ReelForge**, pair with the code shown on the PC, then "Add to Home Screen".

If the script reports a **Public** network, Windows ignores the Private-only firewall rules
there. For your home network, switch it to Private:

```powershell
Set-NetConnectionProfile -Name '<network name>' -NetworkCategory Private
```

The rules intentionally never open the ports on Public networks (cafés, airports).

### Away from home

Install [Tailscale](https://tailscale.com) on the PC and the phone. ReelForge detects it,
adds the Tailscale address and MagicDNS name to its certificate and shows them in Settings.

## Always on: start at boot, updates, watchdog, backups

Recommended for the always-on laptop (elevated PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -AtStartup -WithUpdater -StartNow
```

- **Start at boot** (`-AtStartup`): the task runs "whether the user is logged on or not"
  (S4U, no stored password), so a Windows Update reboot at night costs about a minute, not
  hours. After the first reboot, check Settings → Advanced → Diagnostics still lists the
  GPU encoders. If AMF/Vulkan do not work without a desktop session on your machine, re-run
  without `-AtStartup` and use [Sysinternals Autologon](https://learn.microsoft.com/sysinternals/downloads/autologon)
  plus a lock-on-logon instead.
- **Tailscale**: turn on **Run unattended** in the tray menu, or it disconnects while nobody
  is logged on.
- **Power**: Settings → System → Power: never sleep when plugged in; lid close on AC: do
  nothing; set a 75–80 % charge limit in the vendor utility. Keep Windows Update active hours.
- **Updates** (`update.ps1`, every 5 min): see [docs/remote.md](../../docs/remote.md#updates).
  It deploys only commits whose CI passed, builds in `<data>\releases\<sha>`, smoke-tests
  on ports 38443/38080 (`-SmokeHttpsPort`/`-SmokeHttpPort`), waits for idle, backs up,
  switches `<data>\app`, restarts and rolls back on failure. Log: `<data>\logs\update.log`.
  Run once by hand with `update.ps1 -Now`. A `GITHUB_TOKEN` environment variable raises the
  API limit (not needed for a 5-minute poll).
- **Watchdog**: the same task checks `/api/health`; after 3 failures in a row it kills a
  hung server (the launcher restarts it) or starts the task.
- **Backups** (`backup.ps1`, 03:30): `<data>\backups\reelforge-YYYYMMDD.sqlite` (consistent
  copy) and `config-YYYYMMDD.zip` (certificates, LLM choice), 14 kept. `-MediaDest D:\X`
  also mirrors the original media. Proxies, thumbnails, models, binaries and exports are not
  backed up: they are regenerated or downloaded again.

### Restore

1. `Stop-ScheduledTask ReelForge`
2. Copy `<data>\backups\reelforge-YYYYMMDD.sqlite` over `<data>\reelforge.sqlite` and delete
   `reelforge.sqlite-wal` / `reelforge.sqlite-shm`.
3. Unzip `config-YYYYMMDD.zip` into `<data>` (restores `certs\`: phones stay trusted).
4. `Start-ScheduledTask ReelForge` (proxies and thumbnails are rebuilt as needed).

### Moving an existing install to release folders (once)

An install created before the updater runs the development checkout directly. Move it with
(elevated):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\migrate-to-releases.ps1
```

It builds and smoke-tests a release, re-installs autostart with `-AtStartup -WithUpdater`
from `<data>\app`, backs up and restarts (one outage of a few seconds). `-WhatIf` shows the plan. Data
stays where it is. To go back: `install-autostart.ps1 -RepoRoot <checkout>` and
`rmdir <data>\app`.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\uninstall-autostart.ps1
```

Removes the tasks (ReelForge, ReelForge-Update, ReelForge-Backup), the launcher and the firewall rules. Your data stays in the data directory
unless you add `-RemoveData` (irreversible: deletes projects, media, exports and the CA).
