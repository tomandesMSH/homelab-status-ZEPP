// Settings App, shown in the Zepp phone app
// (Profile > your watch > App settings > Homelab Status).
//
// settingsStorage keys:
//   serverUrl    e.g. https://casaos.tail1234.ts.net
//   token        bearer token of the status endpoint (never shown back in full)
//   testRequest  timestamp; the side service tests the connection when it changes
//   lastResult   JSON { ok, code, text, time } written by the side service
//
// Writing to settingsStorage re-renders this page. This page has no network.
import { normalizeServerUrl, cleanToken } from '../shared/status'

const C = {
  ink: '#1c1c1e',
  muted: '#6b6b70',
  line: '#e2e2e6',
  bg: '#f4f4f6',
  card: '#ffffff',
  accent: '#0a84ff',
  green: '#1f8a3b',
  red: '#d70015',
  amber: '#b25000',
}

const MASK = '••••••••'

function card(children, extra) {
  return View(
    {
      style: {
        background: C.card,
        border: '1px solid ' + C.line,
        borderRadius: '12px',
        padding: '14px 16px',
        margin: '0 16px 16px',
        ...extra,
      },
    },
    children.filter(Boolean),
  )
}

function h(text) {
  return Text({ style: { fontSize: '16px', fontWeight: 'bold', color: C.ink } }, [text])
}

// Text renders inline, so every paragraph gets its own block.
function p(text, style) {
  return View({ style: { marginTop: '6px' } }, [
    Text({ paragraph: true, style: { fontSize: '14px', lineHeight: '20px', color: C.muted, ...style } }, [text]),
  ])
}

function mono(text) {
  return p(text, { fontFamily: 'monospace', fontSize: '12px', color: C.ink })
}

function readResult(storage) {
  try {
    return JSON.parse(storage.getItem('lastResult') || 'null')
  } catch (e) {
    return null
  }
}

function field(input) {
  return View({ style: { marginTop: '12px' } }, [input])
}

const inputStyles = {
  labelStyle: { fontSize: '14px', fontWeight: 'bold', color: C.ink },
  subStyle: {
    fontSize: '15px',
    color: C.ink,
    border: '1px solid ' + C.line,
    borderRadius: '8px',
    padding: '10px 12px',
    marginTop: '6px',
    wordBreak: 'break-all',
  },
}

AppSettingsPage({
  build({ settingsStorage: storage }) {
    const rawUrl = storage.getItem('serverUrl') || ''
    const token = storage.getItem('token') || ''
    const masked = token ? MASK + token.slice(-4) : ''
    const url = rawUrl ? normalizeServerUrl(rawUrl) : null
    const result = readResult(storage)

    let urlNote = null
    if (url && !url.ok) urlNote = p(url.error, { color: C.red })
    else if (url && url.insecure)
      urlNote = p('Plain http: only OK inside your LAN or tailnet. Prefer https (tailscale serve).', { color: C.amber })
    else if (url) urlNote = p('Requests go to ' + url.base + '/status', { fontSize: '12px' })

    let statusCard
    if (!result) {
      statusCard = card([h('Status'), p('Not tested yet. Tap Test connection or open the app on your watch.')])
    } else {
      const color = result.ok ? C.green : C.red
      statusCard = card(
        [
          h(result.ok ? 'Connected' : 'Problem'),
          p(result.time + ' · ' + result.text, { color }),
          result.code === 'auth' ? p('The server rejected the token. Paste the exact STATUS_TOKEN from the server.') : null,
          result.code === 'offline'
            ? p('The phone could not reach the server. Is the server up, and is Tailscale (or your VPN) on, on this phone?')
            : null,
        ],
        { borderLeft: '4px solid ' + color },
      )
    }

    return View({ style: { background: C.bg, minHeight: '100vh', paddingTop: '16px', paddingBottom: '24px' } }, [
      View({ style: { margin: '0 16px 16px' } }, [
        Text({ style: { fontSize: '22px', fontWeight: 'bold', color: C.ink } }, ['Homelab Status']),
        p('CPU, RAM, disks, temperature and Docker containers of your home server, on your watch.'),
      ]),

      statusCard,

      card([
        h('Server'),
        field(
          TextInput({
            label: 'Server URL',
            placeholder: 'https://casaos.tail1234.ts.net',
            value: rawUrl,
            maxLength: 512,
            ...inputStyles,
            onChange: (val) => storage.setItem('serverUrl', String(val || '').trim()),
          }),
        ),
        urlNote,
        field(
          TextInput({
            label: token ? 'Token (saved)' : 'Token',
            placeholder: 'Tap to paste the token',
            // Only the last 4 characters are ever shown.
            value: masked,
            maxLength: 512,
            ...inputStyles,
            onChange: (val) => {
              const clean = cleanToken(val)
              // Ignore an unchanged mask; empty input keeps the saved token.
              if (clean && clean !== masked && clean.indexOf(MASK) !== 0) storage.setItem('token', clean)
            },
          }),
        ),
        p('Stored in the Zepp app on this phone. Only sent to the server URL above, never to the watch.', {
          fontSize: '12px',
        }),
        View({ style: { display: 'flex', flexDirection: 'row', marginTop: '14px' } }, [
          Button({
            label: 'Test connection',
            style: { fontSize: '14px', borderRadius: '8px', color: '#ffffff', background: C.accent, marginRight: '8px' },
            onClick: () => storage.setItem('testRequest', String(Date.now())),
          }),
          token
            ? Button({
                label: 'Remove token',
                style: { fontSize: '14px', borderRadius: '8px', color: C.red, background: C.bg },
                onClick: () => storage.removeItem('token'),
              })
            : null,
        ].filter(Boolean)),
      ]),

      card([
        h('Setup in short'),
        p('1. On the server, run the status endpoint (see the README) with a random token:'),
        mono('openssl rand -hex 32'),
        p('2. Make it reachable from this phone without opening a port, e.g. with Tailscale:'),
        mono('tailscale serve --bg 8765'),
        p('3. Install Tailscale on this phone and keep it connected. The phone makes the request, not the watch.'),
        p('4. Enter the https://….ts.net URL and the token above, then tap Test connection.'),
      ]),
    ])
  },
})
