// Side Service: runs inside the Zepp app on the phone. The watch has no
// internet, so it asks us (method "status.get") and we call the server.
import { BaseSideService } from '@zeppos/zml/base-side'
import {
  ERR,
  cleanToken,
  clock,
  compactStatus,
  countRunning,
  describeFetchError,
  describeHttpFailure,
  fail,
  normalizeServerUrl,
  statusUrl,
} from '../shared/status'

const KEY_URL = 'serverUrl'
const KEY_TOKEN = 'token'
const KEY_RESULT = 'lastResult' // JSON { ok, text, time } shown in the settings page
const KEY_TEST = 'testRequest' // written by the settings page's "Test connection" button

function parseBody(body) {
  if (typeof body !== 'string') return body
  try {
    return JSON.parse(body)
  } catch (e) {
    return null
  }
}

AppSideService(
  BaseSideService({
    onInit() {
      this.busy = null
    },

    onRequest(req, res) {
      // Only answer our own method; zml's built-in handlers deal with the rest.
      if (req.method !== 'status.get') return
      this.getStatus().then((out) => res(null, out))
    },

    // The settings page has no network access, so "Test connection" writes a
    // timestamp to settingsStorage and we answer by updating lastResult.
    onSettingsChange({ key }) {
      if (key === KEY_TEST || key === KEY_URL || key === KEY_TOKEN) this.getStatus()
    },

    report(out) {
      let text
      if (out.ok) {
        const d = out.data
        const ctr = d.ctr ? ' · ' + countRunning(d.ctr) + '/' + d.ctr.length + ' containers up' : ''
        text = 'Connected to ' + d.host + ' · CPU ' + d.cpu + '% · RAM ' + d.ram + '%' + ctr
      } else {
        text = out.message
      }
      this.settings.setItem(KEY_RESULT, JSON.stringify({ ok: out.ok, code: out.code || '', text, time: clock(Date.now()) }))
    },

    getStatus() {
      // Coalesce concurrent calls (watch + settings page) into one request.
      if (!this.busy) {
        this.busy = this.fetchStatus()
          .catch((e) => fail(ERR.parse, String((e && e.message) || e)))
          .then((out) => {
            this.busy = null
            this.report(out)
            return out
          })
      }
      return this.busy
    },

    async fetchStatus() {
      const url = normalizeServerUrl(this.settings.getItem(KEY_URL))
      const token = cleanToken(this.settings.getItem(KEY_TOKEN))
      if (!this.settings.getItem(KEY_URL)) return fail(ERR.notConfigured, 'Set the server URL in the phone settings')
      if (!url.ok) return fail(ERR.badUrl, url.error)
      if (!token) return fail(ERR.notConfigured, 'Set the token in the phone settings')

      let resp
      try {
        // The only request that carries the token, and it only ever goes to the
        // URL the user configured. The token is never logged or sent to the watch.
        resp = await this.fetch({
          url: statusUrl(url.base),
          method: 'GET',
          headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
          timeout: 12000,
        })
      } catch (e) {
        this.log('fetch failed: %s', (e && e.message) || e)
        return describeFetchError(e)
      }

      const status = Number(resp && resp.status)
      if (!(status >= 200 && status < 300)) return describeHttpFailure(status)
      const body = parseBody(resp.body)
      let data
      try {
        data = compactStatus(body)
      } catch (e) {
        return fail(ERR.parse, 'Unexpected response, is this the status URL?')
      }
      return { ok: true, data, at: Date.now() }
    },
  }),
)
