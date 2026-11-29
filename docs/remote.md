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
- Optional: `tailscale serve --https=443 https+insecure://localhost:8443` gives a publicly
  trusted certificate (no CA install, no port number). The name then shows up in public
  certificate-transparency logs.

## What keeps the editor fast on mobile data

| Area      | What happens                                                                                                                                                                                                                                               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxies   | 640 px, H.264 at ~0.8 Mb/s (peak 1.2), keyframe every second, AAC 96k: about **6.5 MB per minute** (the former 960 px proxies were 15–22 MB). Measured SSIM 0.962 against the original at 640 px.                                                          |
| Fetching  | The preview reads ~2 s windows (adapting between 1 and 8 s to the link) and requests the next window when half of the current one is decoded, so the next bytes are normally there before they are needed. A seek cancels the read-ahead.                  |
| New clips | Until a clip's proxy is ready the preview shows its poster: the original (often 4K at ~60 Mb/s) is never streamed to the phone. The poster is published early in the thumbnails job. Proxies have their own GPU slot, so they never wait behind an export. |
| Caching   | The service worker keeps proxies (40 most recent, 30 days) after one background download per proxy; reopening a project costs no proxy bytes, also offline. Projects, assets, packs and trends are kept in IndexedDB, so Home shows at once.               |
| Transport | HTTP/2 (with HTTP/1.1 fallback), Brotli-11 precompressed app files, a long-lived vendor chunk (React, router, Query), and no zod in the first chunk. The text renderer (libass WASM, ~1 MB) loads only for projects with text or captions.                 |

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
   checkout, and test-runs it on spare ports with a copy of the database.
3. It waits until no export, AI job or upload is running, backs the database up, switches
   `<data>\app` to the new folder and restarts (about 2–3 s on an idle machine).
4. If the new version does not answer within 90 s it switches back (restoring the database
   if its schema changed) and skips that commit from then on.

Phones notice the new version on their next connection and show **Update available →
Reload**; nothing reloads by itself in the middle of an edit. Settings → **Updates** has the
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
