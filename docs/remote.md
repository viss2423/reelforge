# Remote use and the always-on host

ReelForge runs on one computer at home. Phones use it through the installed app (PWA),
on the home Wi-Fi or anywhere on mobile data through [Tailscale](https://tailscale.com).
This page covers what makes that fast, and how the host keeps itself up and up to date.

## One address everywhere

Settings → **Remote access** shows the address to install the app from: the computer's
Tailscale MagicDNS name, for example `https://laptop.tail1234.ts.net:8443`. The certificate
already covers it, and at home Tailscale routes it over the LAN directly. Install the app
from this one address only: every address is a separate install, sign-in, cache and
draft store. **Pair another device** shows a pairing QR code for the same address.

Tailscale tips:

- In the Tailscale app on the phone, open the computer's entry: **direct** is good. If it
  says **relay**, enable UPnP / NAT-PMP on the router, otherwise throughput is capped.
- On the computer, turn on **Run unattended** (tray icon → Preferences), so Tailscale stays
  connected when nobody is logged on.

### On any network, without Tailscale on the phone

`tailscale funnel --bg --https=443 https+insecure://localhost:8443` puts the app on
`https://laptop.tail1234.ts.net`: a publicly trusted certificate (no CA install), no port number,
and it stays on after a restart. ReelForge notices it within a few minutes and makes it the address
to install from. The name then shows up in public certificate-transparency logs, and anyone can
open the page, but not a project or a picture without pairing. From the internet pairing works
only in the 10 minutes after the code was shown on the computer or on a paired device, with five
wrong codes per visitor and twenty in all every five minutes. `tailscale funnel --https=443 off`
closes it again.

## When a phone "doesn't work properly"

**On the phone**: Settings → **Connection check** (also `/connection`, which works before
pairing). It tests, in plain words and with the exact fix for each failure:

| Check            | How                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secure page      | opened over https?                                                                                                                                                |
| Reaches computer | median of 5 `/api/health` round trips; ≥ 250 ms is reported as a slow link                                                                                        |
| Paired           | `/api/diagnostics` answers for this device's token                                                                                                                |
| Certificate      | Chrome lets a user tap past "Your connection is not private" but then refuses the service worker with an SSL error: that error is the tell                        |
| Offline app      | service worker registered and controlling the page                                                                                                                |
| Live updates     | a separate WebSocket to `/api/events` gets the host's greeting within 8 s                                                                                         |
| App address      | this app's origin against the host's canonical address (and, when the host is unreachable, the address it named last time)                                        |
| App version      | this build against the web build the host serves                                                                                                                  |
| Network path     | home network / Tailscale direct / Tailscale relayed (DERP region), as the host's `tailscale status` reports it; "not reported" when Tailscale has no current path |
| Upload, download | timed 256 KB → 2 MB upload and 512 KB → 4 MB download (`/api/diagnostics/*`), minus the round trip                                                                |

**Copy report** puts the results in plain text on the clipboard. The check is also offered by
itself: once, quietly, on the first launch after pairing (it speaks up only for real
problems such as an untrusted certificate or a wrong address), and whenever three requests
in a row get no answer or the live connection fails to open four times in a row.

**On the computer**: Settings → Devices shows each device's last activity ("Online now"
while its live connection is open), how it connects and an older app build, and flags a
device that **paired but never came back** (the classic sign of a skipped certificate
step). Every authenticated request and WebSocket heartbeat counts as activity; the database
is written at most once a minute per device.

The plain-HTTP pairing page (`http://<computer>:8080`) opens the steps for the visiting
platform first (Android: search Settings for "CA certificate"; it must be a _CA_
certificate) and checks live whether the device already trusts the certificate.

## What keeps the editor fast on mobile data

| Area      | What happens                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxies   | 640 px, H.264 at ~0.8 Mb/s (peak 1.2), keyframe every second, AAC 96k: about **6.5 MB per minute** (the former 960 px proxies were 15–22 MB). Measured SSIM 0.962 against the original at 640 px.                                                                                                                                                                                                                                        |
| Fetching  | The preview reads ~2 s windows (adapting between 1 and 8 s to the link) and requests the next window when half of the current one is decoded, so the next bytes are normally there before they are needed. A seek cancels the read-ahead.                                                                                                                                                                                                |
| New clips | Until a clip's proxy is ready the preview shows its poster: the original (often 4K at ~60 Mb/s) is never streamed to the phone. The poster is published early in the thumbnails job. Proxies have their own GPU slot, so they never wait behind an export.                                                                                                                                                                               |
| Uploads   | A lost connection is retried for up to 5 minutes (resuming the moment the phone is back online) instead of giving up after ~20 s; uploads that still failed restart by themselves when the browser goes back online, from the chunks the host has. Chunk size follows the learned link speed: about 8 s per chunk with three in flight (1 MiB on a 2 Mb/s relayed link, 8 MiB at home), so a drop throws away ~1.5 MB instead of ~12 MB. |
| Caching   | The service worker keeps proxies (40 most recent, 30 days) after one background download per proxy; reopening a project costs no proxy bytes, also offline. Projects, assets, packs and trends are kept in IndexedDB, so Home shows at once.                                                                                                                                                                                             |
| Transport | HTTP/2 (with HTTP/1.1 fallback), Brotli-11 precompressed app files, a long-lived vendor chunk (React, router, Query), and no zod in the first chunk. The text renderer (libass WASM, ~1 MB) loads only for projects with text or captions.                                                                                                                                                                                               |

Simulated playback over the real sample tables of a 45 s 4K phone clip (serial link, RTT +
bytes / bandwidth; `scratchpad` measurement, not a device test):

| Link              | Before: stalls/min (s stalled/min) | After                       |
| ----------------- | ---------------------------------- | --------------------------- |
| 4G, 9 Mb/s, 85 ms | 45.5 (11.3 s)                      | 1.3 (0.4 s), only the start |
| 4 Mb/s, 120 ms    | 56.3 (37.8 s)                      | 1.3 (0.8 s)                 |
| 2 Mb/s, 150 ms    | 57.6 (83.2 s)                      | 5.4 (3.3 s)                 |

## Updates

The host updates itself from GitHub (`scripts/windows/update.ps1`, every 5 minutes):

1. It looks at the newest commit of `main` and deploys it only once every CI check passed.
2. It builds it in its own folder (`<data>\releases\<commit>`), never in the development
   checkout. A run that is cut off, by a restart or after an hour, goes on where it stopped.
3. It waits until no export, AI job or upload is running, test-runs the new version on spare
   ports with a copy of the database, asks again, backs the database up, switches
   `<data>\app` to the new folder and restarts. The version that is running loads the new one
   next to itself and answers until that is ready, so phones miss the host for a second or two,
   however busy the computer is. The new one opens the database only when the old one has closed
   it, and copies it before it changes its schema.
4. If the new version does not load, the old one never stops. If it fails after that, the old one
   is back in about 10 s, with the database as it was; so it is after a power cut in the middle.
   Should even that not work, the updater switches back after 5 min. That commit is skipped from
   then on.

Phones notice the new version on their next connection. On Home and Settings it applies by
itself after five seconds without a touch, unless a sheet, the photo picker, an upload or
unsaved edits are open. In the editor nothing reloads by itself: **Update available →
Reload** stays, and the update applies on the way back to Home. The files of earlier versions
are kept for open tabs, for a week at least; a tab that is older still and asks for a missing
one reloads by itself, on the same screen, unless photos are being sent, an edit is not saved or
words in the chat are not sent. Settings → **Updates** has the
on/off switch, the last result and **Check for updates now**. The log is
`<data>\logs\update.log`.

## Always on

See [scripts/windows/README.md](../scripts/windows/README.md):

- `install-autostart.ps1 -AtStartup -WithUpdater` starts the server at boot without anyone
  logging on, runs the updater + watchdog every 5 minutes and a nightly backup.
- Power: never sleep on AC, lid closed does nothing, and a 75–80 % charge limit in the
  laptop vendor's utility for a machine that is always plugged in. Keep Windows Update
  active hours; with the boot-time start an overnight reboot costs about a minute.
- Watchdog: three failed health checks in a row restart the server; with `-NtfyTopic`
  deploys, rollbacks and outages are pushed to your phone through ntfy.sh.
