# Homelab Status for Zepp OS

See your home server (Ubuntu / CasaOS) on your Zepp OS watch: CPU, RAM and disk bars, CPU temperature, uptime, and which Docker containers are running.

Interactive preview and install guide: https://tomandes.eu/homelab-status-ZEPP/ (source in `docs/index.html`).

```
server/   Tiny read-only status endpoint (Python, stdlib only), runs with Docker Compose or systemd
zepp/     Zepp OS mini-app (Zeus CLI): Settings App + Side Service + Device App
```

```
 watch  ◀──BLE──  phone (Zepp app)  ──HTTPS + bearer token──▶  Tailscale serve / reverse proxy  ──▶  127.0.0.1:8765
                  Side Service                                                                       homelab-status
```

1. **Server:** [`server/README.md`](server/README.md). Install the endpoint, generate a token, and expose it privately (Tailscale `serve` is recommended; never forward a port).
2. **Watch app:** [`zepp/README.md`](zepp/README.md). Build it with Zeus, then enter the server URL and token in the app's phone settings.

## Quick start

```sh
# on the server
cd server
cp .env.example .env && sed -i "s/^STATUS_TOKEN=.*/STATUS_TOKEN=$(openssl rand -hex 32)/" .env
docker compose up -d --build
sudo tailscale serve --bg 8765          # → https://<server>.<tailnet>.ts.net

# on your computer
cd zepp && npm install && zeus preview
```

Then, in the Zepp app on your phone: **App Settings → Homelab Status**. Enter the URL and token, tap **Test connection**, and open the app on your watch.

## Tests

```sh
cd server && python3 -m unittest      # 16 tests: parsers, auth, rate limit, HTTP server
cd zepp && npm test                   # 10 tests: URL validation, errors, payload, formatting
```
