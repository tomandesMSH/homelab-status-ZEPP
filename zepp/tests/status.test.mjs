import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ERR,
  cleanToken,
  compactStatus,
  containerLabel,
  containerLevel,
  countRunning,
  describeFetchError,
  describeHttpFailure,
  formatBytes,
  formatUptime,
  formatUsed,
  level,
  normalizeServerUrl,
  sortContainers,
  statusUrl,
} from '../shared/status.js'

test('normalizeServerUrl accepts https and strips /status and slashes', () => {
  assert.deepEqual(normalizeServerUrl(' https://casa.tail1234.ts.net/ '), { ok: true, base: 'https://casa.tail1234.ts.net', insecure: false })
  assert.equal(normalizeServerUrl('https://example.com/homelab/status').base, 'https://example.com/homelab')
  assert.equal(normalizeServerUrl('status.example.com').base, 'https://status.example.com')
  assert.equal(normalizeServerUrl('HTTPS://Example.COM:8443').base, 'https://example.com:8443')
  assert.equal(statusUrl('https://a.b'), 'https://a.b/status')
})

test('normalizeServerUrl only allows plain http on LAN / tailnet', () => {
  for (const ok of ['http://192.168.1.10:8765', 'http://100.101.102.103:8765', 'http://casaos.local:8765', 'http://10.0.0.2', 'http://casa.tail1.ts.net']) {
    const r = normalizeServerUrl(ok)
    assert.equal(r.ok, true, ok)
    assert.equal(r.insecure, true)
  }
  for (const bad of ['http://example.com', 'http://8.8.8.8:8765', 'http://172.32.0.1']) {
    assert.equal(normalizeServerUrl(bad).ok, false, bad)
  }
})

test('normalizeServerUrl rejects junk', () => {
  for (const bad of ['', '   ', 'ftp://x', 'https://user:pw@host', 'https://ho st', 'https://a.b?x=1', null]) {
    assert.equal(normalizeServerUrl(bad).ok, false, String(bad))
  }
})

test('cleanToken strips Bearer prefix and whitespace', () => {
  assert.equal(cleanToken('  Bearer abc123 \n'), 'abc123')
  assert.equal(cleanToken(undefined), '')
})

test('HTTP failures are classified', () => {
  assert.equal(describeHttpFailure(401).code, ERR.auth)
  assert.equal(describeHttpFailure(403).code, ERR.auth)
  assert.equal(describeHttpFailure(429).code, ERR.locked)
  assert.equal(describeHttpFailure(502).code, ERR.offline)
  assert.equal(describeHttpFailure(504).code, ERR.offline)
  assert.equal(describeHttpFailure(404).code, ERR.http)
  assert.equal(describeHttpFailure(500).code, ERR.http)
  assert.equal(describeFetchError(new Error('timeout')).code, ERR.offline)
  assert.match(describeFetchError(new Error('SSL handshake failed')).message, /TLS/)
})

const SAMPLE = {
  v: 1,
  hostname: 'casaos',
  uptime_s: 93784,
  cpu: { percent: 12.34, cores: 4, load: [0.52, 0.4, 0.3] },
  memory: { total: 8 * 1024 ** 3, used: 3.1 * 1024 ** 3, percent: 38.8 },
  temperature_c: 47.5,
  disks: [
    { mount: '/', total: 250e9, used: 50e9, percent: 20.4 },
    { mount: '/DATA', total: 2e12, used: 1.9e12, percent: 95.1 },
  ],
  containers: [
    { name: 'jellyfin', state: 'running', health: 'healthy', status: 'Up 3 days (healthy)' },
    { name: 'nextcloud', state: 'exited', health: null, status: 'Exited (1) 1 hour ago' },
  ],
  errors: [],
}

test('compactStatus produces the small watch payload', () => {
  const c = compactStatus(SAMPLE)
  assert.equal(c.host, 'casaos')
  assert.equal(c.cpu, 12)
  assert.equal(c.ram, 39)
  assert.equal(c.temp, 47.5)
  assert.equal(c.load, 0.52)
  assert.deepEqual(c.disks.map((d) => [d.m, d.p]), [['/', 20], ['/DATA', 95]])
  assert.deepEqual(c.ctr, [{ n: 'jellyfin', s: 'running', h: 'healthy' }, { n: 'nextcloud', s: 'exited', h: null }])
  assert.ok(JSON.stringify(c).length < 400)
})

test('compactStatus handles missing docker / temperature and bad input', () => {
  const c = compactStatus({ ...SAMPLE, containers: null, temperature_c: null, errors: ['Docker socket not found'] })
  assert.equal(c.ctr, null)
  assert.equal(c.temp, null)
  assert.deepEqual(c.err, ['Docker socket not found'])
  assert.throws(() => compactStatus(null))
  assert.throws(() => compactStatus({ error: 'unauthorized' }))
  assert.throws(() => compactStatus('<html>'))
})

test('compactStatus caps containers and disks', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ name: 'c' + i, state: 'running' }))
  const disks = Array.from({ length: 9 }, (_, i) => ({ mount: '/m' + i, percent: 1 }))
  const c = compactStatus({ ...SAMPLE, containers: many, disks })
  assert.equal(c.ctr.length, 40)
  assert.equal(c.disks.length, 4)
})

test('formatting', () => {
  assert.equal(formatUptime(93784), '1d 2h')
  assert.equal(formatUptime(3 * 3600 + 120), '3h 2m')
  assert.equal(formatUptime(59), '0m')
  assert.equal(formatUptime(null), '–')
  assert.equal(formatBytes(8 * 1024 ** 3), '8 GB')
  assert.equal(formatBytes(1.5 * 1024 ** 4), '1.5 TB')
  assert.equal(formatUsed(3.1 * 1024 ** 3, 8 * 1024 ** 3), '3.1/8 GB')
  assert.equal(formatUsed(null, 1), '')
  assert.equal(level(10), 'ok')
  assert.equal(level(80), 'warn')
  assert.equal(level(95), 'bad')
})

test('container levels, labels and order', () => {
  const list = [
    { n: 'b-web', s: 'running', h: null },
    { n: 'a-db', s: 'running', h: 'unhealthy' },
    { n: 'paused', s: 'paused', h: null },
    { n: 'z-old', s: 'exited', h: null },
    { n: 'boot', s: 'running', h: 'starting' },
    { n: 'gone', s: 'missing', h: null },
  ]
  assert.equal(containerLevel(list[0]), 'ok')
  assert.equal(containerLevel(list[1]), 'bad')
  assert.equal(containerLabel(list[3]), 'stopped')
  assert.equal(containerLabel(list[4]), 'starting')
  assert.deepEqual(sortContainers(list).map((c) => c.n), ['a-db', 'gone', 'z-old', 'boot', 'b-web', 'paused'])
  assert.equal(countRunning(list), 3)
})
