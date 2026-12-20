# homelab-status (server)

A tiny, read-only HTTP endpoint for your Ubuntu / CasaOS server. It returns CPU %, RAM, disk usage per mount, CPU temperature, uptime and the state of your Docker containers as JSON. The Zepp watch app reads it.

- **One file, no dependencies:** `homelab_status.py`, Python 3.8+ standard library only.
- **Read-only:** it reads `/proc`, `/sys` and `statvfs()`. It only sends `GET /containers/json` to Docker and has no endpoint that changes anything.
- **Bearer token** on `/status`, compared in constant time. 10 wrong tokens from one address in 5 minutes block that address for 5 minutes (HTTP 429).
- **Listens on `127.0.0.1` by default.** You reach it through Tailscale or an HTTPS reverse proxy (see [Exposing it safely](#exposing-it-safely)), never through an open port.

## API

| Request | Auth | Response |
| --- | --- | --- |
| `GET /status` | `Authorization: Bearer <token>` | `200` JSON (below), `401` wrong or missing token, `429` too many wrong tokens |
| `GET /healthz` | none | `200 ok` (no data, for health checks) |

Any other path returns `404`. Any other method returns `405`.

```json
{
  "v": 1,
  "hostname": "casaos",
  "time": 1797739414,
  "uptime_s": 93784,
  "cpu": { "percent": 12.3, "cores": 4, "load": [0.52, 0.40, 0.31] },
  "memory": { "total": 8221065216, "used": 3328599040, "percent": 40.5 },
  "temperature_c": 47.0,
  "disks": [
    { "mount": "/", "total": 250790436864, "used": 50110525440, "percent": 20.9 },
    { "mount": "/DATA", "total": 1968874729472, "used": 1220702142464, "percent": 65.4 }
  ],
  "containers": [
    { "name": "jellyfin", "state": "running", "health": "healthy", "status": "Up 3 days (healthy)" },
    { "name": "nextcloud", "state": "exited", "health": null, "status": "Exited (1) 2 hours ago" }
  ]
}
```

- `cpu.percent` is the whole-machine CPU use over the last interval: the time since the previous request (at least 0.5 s), or a 0.5 s sample if there was no recent request.
- `memory.used` is `MemTotal - MemAvailable`, the same as `free` and htop.
- `disks[].percent` uses the same formula as `df`'s `Use%`.
- `temperature_c` is the CPU package temperature from `coretemp` / `k10temp` / `zenpower` / `cpu_thermal` hwmon, or a CPU thermal zone as a fallback. It is `null` if the machine reports none (common in VMs).
- `containers` is `null` if Docker can't be read. The reason is then in `errors`, e.g. `"Docker socket not found"`. A container you listed that doesn't exist appears with `"state": "missing"`.
- Results are cached for 5 s, so many requests at once cost almost nothing.

## Configuration

All settings are environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `STATUS_TOKEN` | *(required)* | Bearer token, at least 24 characters. Generate it with `openssl rand -hex 32`. |
| `STATUS_TOKEN_FILE` | | Read the token from this file instead (e.g. a Docker secret). |
| `STATUS_BIND` | `127.0.0.1` | Listen address. Keep the loopback address unless you know you need another. |
| `STATUS_PORT` | `8765` | Port. |
| `STATUS_MOUNTS` | `/` | Host mount points to report, comma separated. On CasaOS use `/,/DATA` (and e.g. `/media/HDD` for extra drives). |
| `STATUS_CONTAINERS` | *(all)* | Container names to show, comma separated, e.g. `jellyfin,nextcloud,immich_server`. Empty means all containers. |
| `STATUS_HOSTNAME` | system hostname | Name shown on the watch. Set it when running in Docker, where the hostname is a random ID. |
| `DOCKER_HOST` | `unix:///var/run/docker.sock` | Where to reach Docker. Also accepts `tcp://host:2375` (for a socket proxy) or `off`. |
| `STATUS_HOST_ROOT` | | Set by the Docker setup to `/hostfs`, where the host's `/` is mounted read-only. |
| `STATUS_CACHE_SECONDS` | `5` | How long a result is reused. |
| `STATUS_ACCESS_LOG` | | Set to `1` to log requests (method, path, status; headers and tokens are never logged). |

To find your container names, run `docker ps -a --format '{{.Names}}'`.

## Install

Pick **one** of the two options.

### Option A: Docker Compose (recommended on CasaOS)

```sh
git clone <this repo> && cd homelab-status-ZEPP/server
cp .env.example .env
sed -i "s/^STATUS_TOKEN=.*/STATUS_TOKEN=$(openssl rand -hex 32)/" .env
nano .env                      # set STATUS_MOUNTS, STATUS_CONTAINERS, STATUS_HOSTNAME
docker compose up -d --build
```

What the compose file does:

- The status container runs as an unprivileged user with a read-only root filesystem, all capabilities dropped, `no-new-privileges` and a 64 MB memory limit.
- The host's `/` is mounted **read-only** at `/hostfs`, only so `statvfs()` can measure your disks. `/proc` and `/sys` inside a container already show host-wide CPU, memory, uptime and temperature.
- **The Docker socket is not mounted into the status container.** Anything that can use the Docker socket is effectively root on the host. Instead, [`tecnativa/docker-socket-proxy`](https://github.com/Tecnativa/docker-socket-proxy) holds the socket and only lets `GET /containers/...` through (`CONTAINERS=1`, `POST=0`). Even if the status service were compromised, it couldn't start, stop or exec into anything.
- Port 8765 is published on **`127.0.0.1` only**.

Use SSH for this: CasaOS's *Custom install* UI can't build images from a Dockerfile. The containers still show up in the CasaOS dashboard.

### Option B: systemd (directly on the host)

```sh
sudo useradd --system --no-create-home --shell /usr/sbin/nologin homelab-status
sudo install -D -m 0755 homelab_status.py /opt/homelab-status/homelab_status.py
sudo install -D -m 0600 env.example /etc/homelab-status/env
sudo sed -i "s/^STATUS_TOKEN=.*/STATUS_TOKEN=$(openssl rand -hex 32)/" /etc/homelab-status/env
sudo nano /etc/homelab-status/env         # mounts, containers
sudo install -m 0644 homelab-status.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now homelab-status
journalctl -u homelab-status -f
```

The unit runs as its own system user with a broad systemd sandbox (`ProtectSystem=strict`, no capabilities, `NoNewPrivileges`, ...). To list containers it adds the user to the `docker` group (`SupplementaryGroups=docker`), and **that group is root-equivalent**. If that bothers you, pick one of these:

- run a socket proxy and set `DOCKER_HOST=tcp://127.0.0.1:2375` (the proxy publishes on loopback only), then remove the `SupplementaryGroups` line, or
- set `DOCKER_HOST=off` and remove the line, if you don't need containers.

### Check it

```sh
TOKEN=...   # the value from .env or /etc/homelab-status/env
curl -s http://127.0.0.1:8765/healthz                                          # ok
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/status | python3 -m json.tool
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8765/status         # 401
```

## Tests

```sh
python3 -m unittest -v      # from server/
```

The tests cover parsing `/proc` and `/sys` (with fake files), temperature source selection, container summarising, token checks, config validation, and the real HTTP server: 401, 404, 405, 429 lockout and a full `/status` response.
