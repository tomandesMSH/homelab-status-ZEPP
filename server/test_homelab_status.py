"""Tests for homelab_status. Run: python3 -m unittest -v (from server/)."""

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import homelab_status as hs

TOKEN = "t" * 40

STAT = """cpu  100 0 100 700 100 0 0 0 0 0
cpu0 50 0 50 350 50 0 0 0 0 0
cpu1 50 0 50 350 50 0 0 0 0 0
intr 1
"""
STAT2 = """cpu  200 0 200 1300 100 0 0 0 0 0
cpu0 1 0 0 0 0 0 0 0 0 0
cpu1 1 0 0 0 0 0 0 0 0 0
"""
MEMINFO = """MemTotal:        8000000 kB
MemFree:          500000 kB
MemAvailable:    6000000 kB
Buffers:          100000 kB
"""


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


class ParseTests(unittest.TestCase):
    def test_cpu(self):
        a = hs.parse_cpu_times(STAT)
        b = hs.parse_cpu_times(STAT2)
        self.assertEqual(a, (200, 1000))
        # busy +200 of total +800 -> 25 %
        self.assertEqual(hs.cpu_percent(a, b), 25.0)
        self.assertEqual(hs.cpu_percent(a, a), 0.0)
        self.assertEqual(hs.count_cpus(STAT), 2)

    def test_meminfo(self):
        m = hs.parse_meminfo(MEMINFO)
        self.assertEqual(m["total"], 8000000 * 1024)
        self.assertEqual(m["used"], 2000000 * 1024)
        self.assertEqual(m["percent"], 25.0)

    def test_uptime_load(self):
        self.assertEqual(hs.parse_uptime("12345.67 999.0\n"), 12345)
        self.assertEqual(hs.parse_loadavg("0.10 0.20 0.30 1/200 99\n"), [0.1, 0.2, 0.3])

    def test_health(self):
        self.assertEqual(hs.health_of("Up 3 days (healthy)"), "healthy")
        self.assertEqual(hs.health_of("Up 1 min (health: starting)"), "starting")
        self.assertEqual(hs.health_of("Up 3 days (unhealthy)"), "unhealthy")
        self.assertIsNone(hs.health_of("Exited (0) 2 hours ago"))

    def test_containers_all_and_selected(self):
        raw = [
            {"Names": ["/zeta"], "State": "exited", "Status": "Exited (1) 1 hour ago"},
            {"Names": ["/alpha"], "State": "running", "Status": "Up 2 days (healthy)"},
            {"Names": ["/beta"], "State": "running", "Status": "Up 2 days"},
        ]
        all_ = hs.summarize_containers(raw, [])
        self.assertEqual([c["name"] for c in all_], ["alpha", "beta", "zeta"])
        self.assertEqual(all_[0]["health"], "healthy")
        sel = hs.summarize_containers(raw, ["zeta", "ghost"])
        self.assertEqual([(c["name"], c["state"]) for c in sel], [("zeta", "exited"), ("ghost", "missing")])

    def test_token(self):
        self.assertTrue(hs.token_ok("Bearer " + TOKEN, TOKEN))
        self.assertTrue(hs.token_ok("bearer   " + TOKEN, TOKEN))
        self.assertFalse(hs.token_ok("Bearer " + TOKEN + "x", TOKEN))
        self.assertFalse(hs.token_ok(TOKEN, TOKEN))
        self.assertFalse(hs.token_ok("Basic abc", TOKEN))
        self.assertFalse(hs.token_ok(None, TOKEN))

    def test_config_requires_long_token(self):
        with self.assertRaises(ValueError):
            hs.load_config({"STATUS_TOKEN": "short"})
        cfg = hs.load_config({"STATUS_TOKEN": TOKEN, "STATUS_MOUNTS": "/, /DATA ,", "STATUS_CONTAINERS": "a,b"})
        self.assertEqual(cfg["mounts"], ["/", "/DATA"])
        self.assertEqual(cfg["containers"], ["a", "b"])
        self.assertEqual(cfg["bind"], "127.0.0.1")

    def test_token_file(self):
        with tempfile.NamedTemporaryFile("w", delete=False) as f:
            f.write(TOKEN + "\n")
        try:
            self.assertEqual(hs.load_config({"STATUS_TOKEN_FILE": f.name})["token"], TOKEN)
        finally:
            os.unlink(f.name)


class TemperatureTests(unittest.TestCase):
    def test_hwmon_preferred(self):
        with tempfile.TemporaryDirectory() as d:
            write(d + "/class/hwmon/hwmon0/name", "nvme\n")
            write(d + "/class/hwmon/hwmon0/temp1_input", "35000\n")
            write(d + "/class/hwmon/hwmon1/name", "coretemp\n")
            write(d + "/class/hwmon/hwmon1/temp1_input", "51500\n")
            write(d + "/class/thermal/thermal_zone0/type", "acpitz\n")
            write(d + "/class/thermal/thermal_zone0/temp", "27800\n")
            self.assertEqual(hs.cpu_temperature(d), 51.5)

    def test_thermal_zone_fallback(self):
        with tempfile.TemporaryDirectory() as d:
            write(d + "/class/thermal/thermal_zone0/type", "acpitz\n")
            write(d + "/class/thermal/thermal_zone0/temp", "27800\n")
            write(d + "/class/thermal/thermal_zone1/type", "x86_pkg_temp\n")
            write(d + "/class/thermal/thermal_zone1/temp", "44000\n")
            self.assertEqual(hs.cpu_temperature(d), 44.0)

    def test_none(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIsNone(hs.cpu_temperature(d))


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        p = cls.tmp.name
        write(p + "/proc/stat", STAT)
        write(p + "/proc/meminfo", MEMINFO)
        write(p + "/proc/uptime", "3600.5 100\n")
        write(p + "/proc/loadavg", "0.5 0.4 0.3 1/2 3\n")
        cfg = hs.load_config({
            "STATUS_TOKEN": TOKEN,
            "STATUS_PORT": "0",
            "STATUS_MOUNTS": "/,/does-not-exist",
            "DOCKER_HOST": "unix://" + p + "/no.sock",
            "STATUS_PROC": p + "/proc",
            "STATUS_SYS": p + "/sys",
            "STATUS_HOSTNAME": "casa",
        })
        cls.limiter = hs.FailureLimiter()
        cls.srv = hs.Server(("127.0.0.1", 0), hs.make_handler(cfg, hs.Collector(cfg), cls.limiter))
        cls.base = "http://127.0.0.1:%d" % cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.tmp.cleanup()

    def get(self, path, token=None, method="GET"):
        req = urllib.request.Request(self.base + path, method=method)
        if token:
            req.add_header("Authorization", "Bearer " + token)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_healthz(self):
        self.assertEqual(self.get("/healthz"), (200, b"ok\n"))

    def test_status_requires_token(self):
        self.limiter.fails.clear()
        code, body = self.get("/status")
        self.assertEqual(code, 401)
        self.assertEqual(json.loads(body)["error"], "unauthorized")
        self.assertEqual(self.get("/status", "wrong" * 10)[0], 401)

    def test_status_ok(self):
        self.limiter.fails.clear()
        code, body = self.get("/status", TOKEN)
        self.assertEqual(code, 200)
        d = json.loads(body)
        self.assertEqual(d["v"], 1)
        self.assertEqual(d["hostname"], "casa")
        self.assertEqual(d["uptime_s"], 3600)
        self.assertEqual(d["cpu"]["cores"], 2)
        self.assertEqual(d["memory"]["percent"], 25.0)
        self.assertEqual([x["mount"] for x in d["disks"]], ["/"])
        self.assertIsNone(d["containers"])
        self.assertTrue(any("does-not-exist" in e for e in d["errors"]))
        self.assertTrue(any("Docker" in e for e in d["errors"]))

    def test_other_paths_and_methods(self):
        self.assertEqual(self.get("/", TOKEN)[0], 404)
        self.assertEqual(self.get("/status", TOKEN, method="POST")[0], 405)

    def test_rate_limit(self):
        self.limiter.fails.clear()
        for _ in range(hs.FailureLimiter.MAX):
            self.assertEqual(self.get("/status", "bad" * 10)[0], 401)
        # Locked out now, even with the right token.
        self.assertEqual(self.get("/status", TOKEN)[0], 429)
        self.limiter.fails.clear()
        self.assertEqual(self.get("/status", TOKEN)[0], 200)


if __name__ == "__main__":
    unittest.main()
