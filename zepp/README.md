# Homelab Status for Zepp OS

A Zepp OS mini-app (API_LEVEL 3.0, Zeus CLI) that shows the status of your home server on your watch. The data comes from the [status endpoint in `../server`](../server/README.md).

Interactive preview: https://tomandes.eu/homelab-status-ZEPP/

- **Overview:** host name, CPU temperature, uptime, and bars for CPU, RAM and each disk (up to 4). Bars turn amber at 75 % and red at 90 %. Temperature turns amber at 70 °C and red at 85 °C.
- **Containers:** each container with a coloured dot and its state. Problems are listed first: stopped / unhealthy in red, starting / restarting in amber, then running ones in green. Paused and created containers are grey.
- **Refresh** button on both screens, plus **auto-refresh every 60 s** while a screen is open.
- **Offline and errors are clear:** the last good data stays on screen, **greyed out**, under a red line such as *Server offline · showing data from 14:02*. A rejected token shows *Wrong token · fix it in the phone settings* (see [Errors](#errors-on-the-watch)).
- Works on **round and square** screens. The layout is computed from the real screen size and keeps a narrower column on round screens. Both screens scroll when the content is taller than the display.

## How it works

```
Settings App (phone)   ──settingsStorage──▶   Side Service (phone)   ──BLE──▶   Device App (watch)
 server URL + token                           GET <url>/status                overview + containers
 "Test connection"                            Authorization: Bearer …         pages, cached data
                                                     │
                                                     ▼  HTTPS (Tailscale / reverse proxy)
                                              homelab-status on the server
```

| Part | Path | What it does |
| --- | --- | --- |
| Settings App | `setting/index.js` | Server URL, token (masked: only the last 4 characters are ever shown), **Test connection**, and a status card with the last result. |
| Side Service | `app-side/index.js` | Calls `<url>/status` with the bearer token, turns HTTP and network failures into clear error codes, shrinks the JSON to about 350 bytes, and sends it to the watch. |
| Device App | `page/index.js`, `page/containers.js`, `page/common.js` | The two screens, the 60 s timer, and the last good result cached in `LocalStorage`. |
| Shared logic | `shared/status.js` | URL validation, error classification, payload compaction, formatting, container ordering. Pure functions, unit tested. |

Messaging uses [`@zeppos/zml`](https://www.npmjs.com/package/@zeppos/zml) (`BaseApp` / `BasePage` / `BaseSideService`).

## Token safety

- The token is stored only in the Zepp app's `settingsStorage` for this mini-app. It is **never sent to the watch** and never logged.
- It is attached in exactly one place, `fetchStatus()` in `app-side/index.js`, and only to the URL you configured.
- The URL is validated (`normalizeServerUrl`). It must be `https://`. Plain `http://` is only accepted for LAN and Tailscale addresses, so the token never crosses the internet unencrypted.
- The token is checked by the server in constant time, and repeated wrong tokens get locked out (HTTP 429). See the [server README](../server/README.md).

## Setup

### 1. Run the server part

Follow [`../server/README.md`](../server/README.md): run the endpoint, make it reachable from your phone (Tailscale recommended), and note the URL and token.

### 2. Tools

- Node.js 18+ and the Zeus CLI: `npm i -g @zeppos/zeus-cli`
- A Zepp OS watch on OS 3.0 or later, paired with the Zepp app, or the Zepp OS Simulator.

```sh
cd zepp
npm install
```

### 3. App ID

`app.json` ships with the placeholder `"appId": 20002`. To install on a real watch, create a mini program in the [Zepp Open Platform console](https://console.zepp.com) and put its ID in `app.json` → `app.appId`.

### 4. Developer mode in the Zepp app

Zepp app → **Profile → Settings → About**. Tap the Zepp logo 7 times. **Developer Mode** then appears under Profile → Settings.

### 5. Run it

```sh
zeus dev        # Simulator: start the Zepp OS Simulator first; try a round (e.g. Balance) and a square (e.g. GTS 4) device
zeus preview    # Real watch: log in, pick the device, scan the QR code in Zepp app → Developer Mode → Scan
zeus build      # Produces dist/*.zab
```

### 6. Configure on the phone

Zepp app → **Profile → your watch → App Settings → Homelab Status**:

1. **Server URL:** e.g. `https://casaos.tail1234.ts.net`. A trailing `/status` is fine, it's stripped.
2. **Token:** paste the `STATUS_TOKEN` from the server. A pasted `Bearer ` prefix is removed.
3. Tap **Test connection**. The status card should say *Connected to casaos · CPU 12% · RAM 40% · 5/6 containers up*.

If the status card doesn't change, the side service isn't running yet. Open the app on the watch once and try again.

Then open **Homelab Status** on the watch.

## Using it on the watch

- **Overview:** the status line under the host name shows *Updated 14:02* or what is wrong. Scroll down for the disks and buttons. **Refresh** fetches now. **Containers N/M** opens the list.
- **Containers:** the header shows *N of M running*. Scroll the list. **Refresh** is at the bottom.
- Both screens refresh themselves every 60 seconds while they are open. Nothing runs in the background after you leave the app.

## Errors on the watch

| Watch shows | Cause | Fix |
| --- | --- | --- |
| **Wrong token** · fix it in the phone settings | The server answered 401/403 | Paste the exact `STATUS_TOKEN` again. Check for missing characters. |
| **Locked: too many wrong tokens** · try again in 5 min | The server answered 429 after 10 wrong tokens | Wait 5 minutes, then fix the token. |
| **Server offline** · showing data from 14:02 | No connection, or the proxy answered 502/503/504 (service down) | Is the server up? Is Tailscale/VPN connected **on the phone**? |
| **Server unreachable** / **TLS error, check the certificate** | Same, with no cached data yet. Or the HTTPS certificate isn't trusted by the phone | See above. Use a publicly trusted certificate (Tailscale serve does this). |
| **Phone not reachable** · showing data from … | The watch couldn't reach the Side Service | Bluetooth on? Zepp app running on the phone? |
| **Not set up** · open the app settings on your phone | URL or token missing, or the URL is invalid (e.g. plain http to a public host) | Fill in the phone settings. The settings page explains what's wrong with the URL. |
| **Not found (404), check the URL** | Something answered, but not the status endpoint | Check the URL and path prefix. |
| **Docker not available** (Containers screen) | The server can't read Docker; the reason is shown | See the server README (socket proxy / `docker` group). |

When an error comes from a manual **Refresh**, a toast also shows the message. Wrong-token and offline errors are already shown in red on screen, so they don't get one.

## Development

```sh
npm test        # unit tests for shared/status.js
npm run icon    # regenerate assets/common.{r,s}/icon.png
```

### Lessons carried over from the earlier -ZEPP apps

- **`@zeppos/zml` is pinned to `0.0.43`.** 0.0.50 bundles a class field named `set`, which the older QuickJS on some watches (e.g. Amazfit Bip 6) rejects with `SyntaxError: invalid property name` during `zeus preview`. Plain `zeus build` doesn't show the error.
- **Layout comes from `getDeviceInfo()`** (real pixels, not scaled by `designWidth`) and `SCREEN_SHAPE_ROUND`. The system status bar is hidden (inside a `try`, since some devices don't support it) because it overlaps the top of square screens.
- **The response body can arrive as a string or as parsed JSON**, depending on the Zepp app version. The side service handles both.
- **The Settings App has no network.** *Test connection* writes a timestamp to `settingsStorage`. The side service sees it in `onSettingsChange`, runs the request and writes `lastResult` back, which re-renders the page.
- **In the Settings App, `Text` renders inline,** so every paragraph is wrapped in its own `View`.
- **The side service answers only its own method** (`status.get`) and leaves the rest to zml's built-in handlers. Simultaneous requests from the watch and the settings page share one HTTP call.
- **The watch has to start every sync** (a Zepp OS rule). Settings changes take effect at the next refresh.
- **The last good data is cached on the watch,** so the app shows something at once and stays useful when the phone or server is away.

## Limitations

- The phone makes the request, so the phone must reach the server (Tailscale or VPN on the phone when you're away from home).
- At most 4 disks and 40 containers are sent to the watch. Use `STATUS_MOUNTS` / `STATUS_CONTAINERS` on the server to choose which ones.
- No background alerts: Zepp OS mini-apps can't poll while closed.
