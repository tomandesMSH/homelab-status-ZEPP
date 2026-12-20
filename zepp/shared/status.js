// Pure helpers shared by the side service, the watch pages and the settings
// page. No Zepp OS imports here, so everything is unit tested with Node.

export const MAX_CONTAINERS = 40
export const MAX_DISKS = 4

// ---------------------------------------------------------------- server URL

function isPrivateHost(host) {
  const h = host.toLowerCase()
  if (h === 'localhost' || /\.(local|lan|home\.arpa|internal|ts\.net)$/.test(h)) return true
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const a = +m[1]
  const b = +m[2]
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127) // Tailscale / CGNAT
  )
}

/**
 * Validates what the user typed as the server URL.
 * Accepts "https://host[:port][/prefix]" (a trailing "/status" is stripped).
 * Plain http is only accepted for LAN / Tailscale addresses, because the
 * bearer token would otherwise cross the internet unencrypted.
 * Returns { ok, base, insecure, error }.
 */
export function normalizeServerUrl(input) {
  let s = String(input == null ? '' : input).trim()
  if (!s) return { ok: false, error: 'Server URL is not set' }
  if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s
  const m = s.match(/^(https?):\/\/([^/?#@\s]+?)(?::(\d{1,5}))?(\/[^?#\s]*)?$/i)
  if (!m) return { ok: false, error: 'Not a valid URL' }
  const scheme = m[1].toLowerCase()
  const host = m[2].toLowerCase()
  const port = m[3] ? ':' + m[3] : ''
  const path = (m[4] || '').replace(/\/+$/, '').replace(/\/status$/, '')
  if (!/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/.test(host)) return { ok: false, error: 'Not a valid host name' }
  const insecure = scheme === 'http'
  if (insecure && !isPrivateHost(host)) {
    return { ok: false, error: 'Use https:// (plain http is only allowed for LAN or Tailscale addresses)' }
  }
  return { ok: true, base: scheme + '://' + host + port + path, insecure }
}

export function statusUrl(base) {
  return base + '/status'
}

export function cleanToken(raw) {
  return String(raw == null ? '' : raw)
    .trim()
    .replace(/^Bearer\s+/i, '')
}

// ---------------------------------------------------------------- errors

export const ERR = {
  notConfigured: 'not_configured',
  badUrl: 'bad_url',
  auth: 'auth',
  locked: 'locked',
  offline: 'offline',
  http: 'http',
  parse: 'parse',
  phone: 'phone', // set by the watch when the phone does not answer
}

export function fail(code, message) {
  return { ok: false, code, message }
}

/** Turns a non-2xx HTTP status from the server (or its proxy) into an error. */
export function describeHttpFailure(status) {
  if (status === 401 || status === 403) return fail(ERR.auth, 'Wrong token')
  if (status === 429) return fail(ERR.locked, 'Too many wrong tokens, wait 5 min')
  if (status === 404) return fail(ERR.http, 'Not found (404), check the URL')
  // A reverse proxy / tailscale serve answers 502-504 when the service is down.
  if (status === 502 || status === 503 || status === 504) return fail(ERR.offline, 'Server offline (HTTP ' + status + ')')
  return fail(ERR.http, 'Server error (HTTP ' + status + ')')
}

/** A fetch that threw (DNS, refused, timeout, TLS...) means the server is unreachable. */
export function describeFetchError(err) {
  const msg = String((err && err.message) || err || '')
  if (/cert|ssl|tls|handshake/i.test(msg)) return fail(ERR.offline, 'TLS error, check the certificate')
  return fail(ERR.offline, 'Server unreachable')
}

// ---------------------------------------------------------------- payload

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function pct(v) {
  const n = num(v)
  return n == null ? null : Math.max(0, Math.min(100, Math.round(n)))
}

function short(s, n) {
  s = String(s == null ? '' : s)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

/**
 * Shrinks the server's JSON to the few hundred bytes the watch needs
 * (BLE messages are small and slow). Throws on an unexpected shape.
 */
export function compactStatus(body) {
  if (!body || typeof body !== 'object' || !body.cpu || !body.memory) throw new Error('Unexpected response')
  const disks = Array.isArray(body.disks) ? body.disks : []
  const containers = Array.isArray(body.containers) ? body.containers : null
  const errors = Array.isArray(body.errors) ? body.errors : []
  const load = Array.isArray(body.cpu.load) ? num(body.cpu.load[0]) : null
  return {
    v: 1,
    host: short(body.hostname || 'server', 24),
    up: num(body.uptime_s),
    cpu: pct(body.cpu.percent),
    cores: num(body.cpu.cores),
    load,
    ram: pct(body.memory.percent),
    ramUsed: num(body.memory.used),
    ramTotal: num(body.memory.total),
    temp: body.temperature_c == null ? null : num(body.temperature_c),
    disks: disks.slice(0, MAX_DISKS).map((d) => ({
      m: short(d.mount, 20),
      p: pct(d.percent),
      u: num(d.used),
      t: num(d.total),
    })),
    ctr: containers
      ? containers.slice(0, MAX_CONTAINERS).map((c) => ({
          n: short(c.name, 32),
          s: String(c.state || 'unknown'),
          h: c.health || null,
        }))
      : null,
    err: errors.slice(0, 3).map((e) => short(e, 60)),
  }
}

// ---------------------------------------------------------------- formatting

export function formatUptime(sec) {
  if (sec == null || !(sec >= 0)) return '–'
  const m = Math.floor(sec / 60)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (d > 0) return d + 'd ' + h + 'h'
  if (h > 0) return h + 'h ' + (m % 60) + 'm'
  return m + 'm'
}

export function formatBytes(n) {
  if (n == null || !(n >= 0)) return '–'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (n >= 1000 && i < units.length - 1) {
    n /= 1024
    i++
  }
  const s = n >= 100 || i === 0 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, '')
  return s + ' ' + units[i]
}

/** "3.1/7.7 GB" (unit of the total, shared). */
export function formatUsed(used, total) {
  if (used == null || total == null) return ''
  const t = formatBytes(total).split(' ')
  const factor = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, PB: 5 }[t[1]]
  const u = used / Math.pow(1024, factor)
  const us = u >= 100 ? String(Math.round(u)) : u.toFixed(1).replace(/\.0$/, '')
  return us + '/' + t[0] + ' ' + t[1]
}

export function formatTemp(c) {
  return c == null ? '–' : Math.round(c) + '°C'
}

export function clock(ms) {
  const d = new Date(ms)
  const pad = (n) => (n < 10 ? '0' + n : '' + n)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** Severity for a percentage bar. */
export function level(p) {
  if (p == null) return 'none'
  if (p >= 90) return 'bad'
  if (p >= 75) return 'warn'
  return 'ok'
}

export function tempLevel(c) {
  if (c == null) return 'none'
  if (c >= 85) return 'bad'
  if (c >= 70) return 'warn'
  return 'ok'
}

/** ok = running (and healthy if it has a healthcheck), warn = degraded, bad = down, off = intentionally not running. */
export function containerLevel(c) {
  if (c.s === 'running') return c.h === 'unhealthy' ? 'bad' : c.h === 'starting' ? 'warn' : 'ok'
  if (c.s === 'restarting') return 'warn'
  if (c.s === 'paused' || c.s === 'created') return 'off'
  return 'bad' // exited, dead, missing, unknown
}

export function containerLabel(c) {
  if (c.s === 'running') return c.h === 'unhealthy' ? 'unhealthy' : c.h === 'starting' ? 'starting' : 'running'
  if (c.s === 'exited') return 'stopped'
  return c.s
}

/** Problems first (down, then degraded), then running, then paused/created; by name within each. */
export function sortContainers(list) {
  const rank = { bad: 0, warn: 1, ok: 2, off: 3 }
  return list.slice().sort((a, b) => rank[containerLevel(a)] - rank[containerLevel(b)] || a.n.localeCompare(b.n))
}

export function countRunning(list) {
  return list.filter((c) => c.s === 'running').length
}
