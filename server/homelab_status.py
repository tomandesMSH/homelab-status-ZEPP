#!/usr/bin/env python3
"""homelab-status: a tiny, read-only status endpoint for a home server.

GET /status   -> JSON with CPU %, RAM, disks, CPU temperature, uptime and
                 Docker containers. Requires "Authorization: Bearer <token>".
GET /healthz  -> "ok" (no auth, no data; for Docker/uptime checks).

Python 3.8+ standard library only. Linux only (reads /proc and /sys).
Configuration comes from environment variables, see README.md.
"""

import hmac
import http.client
import json
import os
import re
import socket
import socketserver
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

VERSION = "1.0.0"
SCHEMA = 1
MIN_TOKEN_LEN = 24

# ---------------------------------------------------------------- config


def load_config(env=None):
    env = os.environ if env is None else env

    token = env.get("STATUS_TOKEN", "").strip()
    token_file = env.get("STATUS_TOKEN_FILE", "").strip()
    if not token and token_file:
        with open(token_file, "r", encoding="utf-8") as f:
            token = f.read().strip()
    if len(token) < MIN_TOKEN_LEN:
        raise ValueError(
            "STATUS_TOKEN (or STATUS_TOKEN_FILE) must be set to a random string of at least %d characters. "
            "Generate one with: openssl rand -hex 32" % MIN_TOKEN_LEN
        )

    def split(name, default=""):
        return [p.strip() for p in env.get(name, default).split(",") if p.strip()]

    return {
        "token": token,
        "bind": env.get("STATUS_BIND", "127.0.0.1"),
        "port": int(env.get("STATUS_PORT", "8765")),
        # Paths as seen on the host, e.g. "/,/DATA".
        "mounts": split("STATUS_MOUNTS", "/"),
        # Where the host's / is mounted inside the container ("" when running on the host).
        "host_root": env.get("STATUS_HOST_ROOT", "").rstrip("/"),
        # Container names to report; empty = all containers.
        "containers": split("STATUS_CONTAINERS"),
        # unix:///var/run/docker.sock or tcp://socket-proxy:2375; "off" disables Docker.
        "docker_host": env.get("DOCKER_HOST", "unix:///var/run/docker.sock"),
        "hostname": env.get("STATUS_HOSTNAME", "") or socket.gethostname(),
        "cache_seconds": float(env.get("STATUS_CACHE_SECONDS", "5")),
        "proc": env.get("STATUS_PROC", "/proc"),
        "sys": env.get("STATUS_SYS", "/sys"),
    }


# ---------------------------------------------------------------- /proc readers


def read_text(path):
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def parse_cpu_times(stat_text):
    """(busy, total) jiffies from the aggregate "cpu" line of /proc/stat."""
    for line in stat_text.splitlines():
        if line.startswith("cpu "):
            v = [int(x) for x in line.split()[1:]]
            # user nice system idle iowait irq softirq steal [guest guest_nice]
            # guest time is already included in user/nice.
            v = (v + [0] * 8)[:8]
            idle = v[3] + v[4]
            total = sum(v)
            return total - idle, total
    raise ValueError("no cpu line in /proc/stat")


def cpu_percent(prev, cur):
    busy = cur[0] - prev[0]
    total = cur[1] - prev[1]
    if total <= 0:
        return 0.0
    return round(max(0.0, min(100.0, 100.0 * busy / total)), 1)


def count_cpus(stat_text):
    return sum(1 for line in stat_text.splitlines() if re.match(r"cpu\d+ ", line)) or 1


def parse_meminfo(text):
    kb = {}
    for line in text.splitlines():
        m = re.match(r"(\w+):\s+(\d+)", line)
        if m:
            kb[m.group(1)] = int(m.group(2)) * 1024
    total = kb.get("MemTotal", 0)
    if "MemAvailable" in kb:
        available = kb["MemAvailable"]
    else:  # very old kernels
        available = kb.get("MemFree", 0) + kb.get("Buffers", 0) + kb.get("Cached", 0)
    used = max(0, total - available)
    return {
        "total": total,
        "used": used,
        "percent": round(100.0 * used / total, 1) if total else 0.0,
    }


def parse_uptime(text):
    return int(float(text.split()[0]))


def parse_loadavg(text):
    return [float(x) for x in text.split()[:3]]


# ---------------------------------------------------------------- temperature

# hwmon drivers that report the CPU package/die temperature, best first.
CPU_HWMON = ["coretemp", "k10temp", "zenpower", "cpu_thermal", "soc_thermal", "cpu"]
# thermal_zone types that are the CPU, best first.
CPU_ZONES = ["x86_pkg_temp", "cpu-thermal", "cpu_thermal", "soc-thermal", "soc_thermal", "cpu", "acpitz"]


def _read_milli(path):
    try:
        v = int(read_text(path).strip())
    except (OSError, ValueError):
        return None
    c = v / 1000.0
    return round(c, 1) if -40 < c < 150 else None


def cpu_temperature(sys_root="/sys"):
    """CPU temperature in °C, or None if the machine does not expose one."""
    hw = os.path.join(sys_root, "class", "hwmon")
    found = {}
    try:
        for d in sorted(os.listdir(hw)):
            base = os.path.join(hw, d)
            try:
                name = read_text(os.path.join(base, "name")).strip()
            except OSError:
                continue
            if name in CPU_HWMON and name not in found:
                # temp1 is the package (coretemp) / Tctl (k10temp).
                t = _read_milli(os.path.join(base, "temp1_input"))
                if t is not None:
                    found[name] = t
    except OSError:
        pass
    for name in CPU_HWMON:
        if name in found:
            return found[name]

    tz = os.path.join(sys_root, "class", "thermal")
    zones = {}
    try:
        for d in sorted(os.listdir(tz)):
            if not d.startswith("thermal_zone"):
                continue
            try:
                kind = read_text(os.path.join(tz, d, "type")).strip()
            except OSError:
                continue
            t = _read_milli(os.path.join(tz, d, "temp"))
            if t is not None and kind not in zones:
                zones[kind] = t
    except OSError:
        pass
    for kind in CPU_ZONES:
        if kind in zones:
            return zones[kind]
    return None


# ---------------------------------------------------------------- disks


def disk_usage(mount, host_root=""):
    path = (host_root + mount) if host_root else mount
    st = os.statvfs(path)
    total = st.f_blocks * st.f_frsize
    free = st.f_bavail * st.f_frsize  # what non-root users can still write, like df
    used = (st.f_blocks - st.f_bfree) * st.f_frsize
    # df's Use%: used / (used + available)
    denom = used + free
    return {
        "mount": mount,
        "total": total,
        "used": used,
        "percent": round(100.0 * used / denom, 1) if denom else 0.0,
    }


# ---------------------------------------------------------------- docker


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout=3):
        super().__init__("localhost", timeout=timeout)
        self.unix_path = path

    def connect(self):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(self.timeout)
        s.connect(self.unix_path)
        self.sock = s


def docker_get(docker_host, path, timeout=3):
    """GET a Docker Engine API path. Only GET is ever used: this is read-only."""
    u = urlsplit(docker_host)
    if u.scheme == "unix":
        conn = UnixHTTPConnection(u.path, timeout=timeout)
    elif u.scheme in ("tcp", "http"):
        conn = http.client.HTTPConnection(u.hostname, u.port or 2375, timeout=timeout)
    else:
        raise ValueError("unsupported DOCKER_HOST " + docker_host)
    try:
        conn.request("GET", path, headers={"Host": "docker"})
        res = conn.getresponse()
        body = res.read()
        if res.status != 200:
            raise RuntimeError("Docker API HTTP %d" % res.status)
        return json.loads(body.decode("utf-8"))
    finally:
        conn.close()


def health_of(status_text):
    m = re.search(r"\((healthy|unhealthy|health: starting)\)", status_text or "")
    if not m:
        return None
    return "starting" if m.group(1) == "health: starting" else m.group(1)


def summarize_containers(raw, wanted):
    """Compact Docker's /containers/json into what the watch needs.

    wanted: list of names to keep (in that order; missing ones are reported as
    "missing"). Empty list = every container, running first, then by name.
    """
    by_name = {}
    for c in raw:
        names = c.get("Names") or []
        name = (names[0] if names else c.get("Id", "")[:12]).lstrip("/")
        status = c.get("Status", "")
        by_name[name] = {
            "name": name,
            "state": c.get("State", "unknown"),  # running, exited, restarting, paused, created, dead
            "health": health_of(status),
            "status": status,  # e.g. "Up 3 days (healthy)" / "Exited (0) 2 hours ago"
        }
    if wanted:
        out = []
        for n in wanted:
            out.append(by_name.get(n) or {"name": n, "state": "missing", "health": None, "status": "Not found"})
        return out
    return sorted(by_name.values(), key=lambda c: (c["state"] != "running", c["name"].lower()))


def containers(cfg):
    if cfg["docker_host"].lower() in ("", "off", "none", "disabled"):
        return None, None
    try:
        raw = docker_get(cfg["docker_host"], "/containers/json?all=1")
        return summarize_containers(raw, cfg["containers"]), None
    except FileNotFoundError:
        return None, "Docker socket not found"
    except PermissionError:
        return None, "No permission for Docker socket"
    except Exception as e:  # noqa: BLE001 - report, never crash the endpoint
        return None, "Docker unavailable: %s" % type(e).__name__


# ---------------------------------------------------------------- collector


class Collector:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.Lock()
        self.cache = None
        self.cache_at = 0.0
        self.cpu_prev = None
        self.cpu_prev_at = 0.0

    def _cpu(self, stat_text):
        cur = parse_cpu_times(stat_text)
        prev, age = self.cpu_prev, time.monotonic() - self.cpu_prev_at
        if prev is None or age > 60 or age < 0.5:
            # No recent sample: take a short one now.
            time.sleep(0.5)
            prev, cur = cur, parse_cpu_times(read_text(os.path.join(self.cfg["proc"], "stat")))
        self.cpu_prev, self.cpu_prev_at = cur, time.monotonic()
        return cpu_percent(prev, cur)

    def collect(self):
        cfg = self.cfg
        proc = cfg["proc"]
        stat = read_text(os.path.join(proc, "stat"))
        disks, disk_errors = [], []
        for m in cfg["mounts"]:
            try:
                disks.append(disk_usage(m, cfg["host_root"]))
            except OSError as e:
                disk_errors.append("%s: %s" % (m, e.strerror or type(e).__name__))
        conts, docker_error = containers(cfg)
        data = {
            "v": SCHEMA,
            "hostname": cfg["hostname"],
            "time": int(time.time()),
            "uptime_s": parse_uptime(read_text(os.path.join(proc, "uptime"))),
            "cpu": {
                "percent": self._cpu(stat),
                "cores": count_cpus(stat),
                "load": parse_loadavg(read_text(os.path.join(proc, "loadavg"))),
            },
            "memory": parse_meminfo(read_text(os.path.join(proc, "meminfo"))),
            "temperature_c": cpu_temperature(cfg["sys"]),
            "disks": disks,
            "containers": conts,
        }
        errors = disk_errors + ([docker_error] if docker_error else [])
        if errors:
            data["errors"] = errors
        return data

    def get(self):
        with self.lock:
            now = time.monotonic()
            if self.cache is None or now - self.cache_at >= self.cfg["cache_seconds"]:
                self.cache = self.collect()
                self.cache_at = time.monotonic()
            return self.cache


# ---------------------------------------------------------------- auth + HTTP


class FailureLimiter:
    """Slows down token guessing: after MAX failures from one address in
    WINDOW seconds, that address gets 429 until the window passes."""

    MAX = 10
    WINDOW = 300

    def __init__(self):
        self.lock = threading.Lock()
        self.fails = {}

    def blocked(self, addr):
        with self.lock:
            now = time.monotonic()
            hits = [t for t in self.fails.get(addr, []) if now - t < self.WINDOW]
            self.fails[addr] = hits
            if not hits:
                self.fails.pop(addr, None)
            return len(hits) >= self.MAX

    def fail(self, addr):
        with self.lock:
            self.fails.setdefault(addr, []).append(time.monotonic())
            if len(self.fails) > 10000:  # bound memory
                self.fails.clear()


def token_ok(header, token):
    if not header:
        return False
    m = re.match(r"\s*Bearer\s+(\S+)\s*$", header, re.IGNORECASE)
    if not m:
        return False
    return hmac.compare_digest(m.group(1).encode("utf-8"), token.encode("utf-8"))


def make_handler(cfg, collector, limiter):
    class Handler(BaseHTTPRequestHandler):
        server_version = "homelab-status/" + VERSION
        protocol_version = "HTTP/1.1"

        def version_string(self):
            return self.server_version

        def log_message(self, fmt, *args):  # quiet; never log headers (token)
            if os.environ.get("STATUS_ACCESS_LOG") == "1":
                sys.stderr.write("%s %s\n" % (self.client_address[0], fmt % args))

        def client(self):
            # Behind a local reverse proxy every request comes from 127.0.0.1;
            # use the forwarded address for rate limiting only in that case.
            addr = self.client_address[0]
            fwd = self.headers.get("X-Forwarded-For")
            if fwd and addr in ("127.0.0.1", "::1"):
                return fwd.split(",")[-1].strip()
            return addr

        def send(self, code, body, ctype="application/json", extra=None):
            raw = body if isinstance(body, bytes) else json.dumps(body, separators=(",", ":")).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype + "; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)

        def do_GET(self):
            path = urlsplit(self.path).path.rstrip("/") or "/"
            if path == "/healthz":
                return self.send(200, b"ok\n", "text/plain")
            if path != "/status":
                return self.send(404, {"error": "not_found"})

            who = self.client()
            if limiter.blocked(who):
                return self.send(429, {"error": "too_many_attempts"}, extra={"Retry-After": str(limiter.WINDOW)})
            if not token_ok(self.headers.get("Authorization"), cfg["token"]):
                limiter.fail(who)
                return self.send(401, {"error": "unauthorized"}, extra={"WWW-Authenticate": 'Bearer realm="homelab-status"'})
            try:
                return self.send(200, collector.get())
            except Exception as e:  # noqa: BLE001
                sys.stderr.write("collect failed: %r\n" % (e,))
                return self.send(500, {"error": "collect_failed"})

        do_HEAD = do_GET

        def _method_not_allowed(self):
            self.send(405, {"error": "method_not_allowed"}, extra={"Allow": "GET, HEAD"})

        do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _method_not_allowed

    return Handler


class Server(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, handler):
        if ":" in addr[0]:
            self.address_family = socket.AF_INET6
        super().__init__(addr, handler)


def main():
    try:
        cfg = load_config()
    except (ValueError, OSError) as e:
        sys.stderr.write("homelab-status: %s\n" % e)
        return 2
    collector = Collector(cfg)
    srv = Server((cfg["bind"], cfg["port"]), make_handler(cfg, collector, FailureLimiter()))
    srv.timeout = 10
    sys.stderr.write(
        "homelab-status %s listening on %s:%d (mounts=%s, containers=%s)\n"
        % (VERSION, cfg["bind"], cfg["port"], ",".join(cfg["mounts"]), ",".join(cfg["containers"]) or "all")
    )
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
