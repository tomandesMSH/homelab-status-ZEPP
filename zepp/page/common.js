// Layout, widgets, cache and the shared refresh flow for both watch pages.
import { getDeviceInfo, SCREEN_SHAPE_ROUND } from '@zos/device'
import { LocalStorage } from '@zos/storage'
import * as zosUi from '@zos/ui'
import { createWidget, deleteWidget, widget, prop, align, text_style } from '@zos/ui'
import { ERR, clock } from '../shared/status'

// Real pixel sizes; getDeviceInfo is not scaled by designWidth.
const info = getDeviceInfo()
export const W = info.width
export const H = info.height
export const ROUND = info.screenShape === SCREEN_SHAPE_ROUND

// Designed for 480 px, scaled; round screens a bit smaller to fit the circle.
const S = (Math.min(W, H) / 480) * (ROUND ? 0.92 : 1)
export const px = (n) => Math.max(1, Math.round(n * S))

// Round screens lose their corners: narrower content column, more top/bottom room.
export const X = Math.round(ROUND ? W * 0.13 : W * 0.06)
export const CW = W - 2 * X
export const TOP = ROUND ? Math.round(H * 0.1) : px(14)
export const BOTTOM_PAD = ROUND ? Math.round(H * 0.16) : px(24)

export const AUTO_REFRESH_MS = 60 * 1000

export const C = {
  bg: 0x000000,
  text: 0xffffff,
  dim: 0x8e8e93,
  track: 0x2c2c2e,
  card: 0x1c1c1e,
  button: 0x2c2c2e,
  buttonPress: 0x3a3a3c,
  primary: 0x0a84ff,
  primaryPress: 0x0060df,
  stale: 0x48484a, // bars when the data is old (server offline)
  ok: 0x30d158,
  warn: 0xffb340,
  bad: 0xff453a,
  off: 0x8e8e93,
  none: 0x2c2c2e,
}

/** The system title bar overlaps the top of the page on square watches. */
export function hideStatusBar() {
  try {
    if (typeof zosUi.setStatusBarVisible === 'function') zosUi.setStatusBarVisible(false)
  } catch (e) {
    // not supported on this device
  }
}

export function text(opts) {
  return createWidget(widget.TEXT, {
    color: C.text,
    text_size: px(28),
    align_h: align.LEFT,
    align_v: align.CENTER_V,
    text_style: text_style.ELLIPSIS,
    ...opts,
  })
}

export function rect(opts) {
  return createWidget(widget.FILL_RECT, { color: C.card, radius: 0, ...opts })
}

/** Pill button that ignores taps while disabled (and looks dimmed). */
export function button({ primary, onTap, ...props }) {
  const normal = primary ? C.primary : C.button
  const press = primary ? C.primaryPress : C.buttonPress
  const base = { color: C.text, radius: Math.round(props.h / 2), text_size: px(26), ...props }
  let enabled = true
  const w = createWidget(widget.BUTTON, {
    ...base,
    normal_color: normal,
    press_color: press,
    click_func: () => {
      if (enabled && onTap) onTap()
    },
  })
  return {
    widget: w,
    setEnabled(next) {
      if (next === enabled) return
      enabled = next
      w.setProperty(prop.MORE, {
        ...base,
        normal_color: next ? normal : C.card,
        press_color: next ? press : C.card,
        color: next ? C.text : C.dim,
      })
    },
  }
}

/** Keeps track of widgets that are rebuilt when the data changes shape. */
export function widgetBag() {
  let list = []
  return {
    add(w) {
      if (w) list.push(w)
      return w
    },
    clear() {
      list.forEach((w) => {
        try {
          deleteWidget(w)
        } catch (e) {
          // already gone
        }
      })
      list = []
    },
  }
}

// ---------------------------------------------------------------- cache

// The last good status survives app restarts, so something is shown at once
// and while the server or phone is unreachable.
const KEY_CACHE = 'status'
let storage = null
function store() {
  if (!storage) storage = new LocalStorage()
  return storage
}

export function loadCache() {
  try {
    const c = JSON.parse(store().getItem(KEY_CACHE) || 'null')
    return c && c.data && c.data.v === 1 ? c : null
  } catch (e) {
    return null
  }
}

export function saveCache(data, at) {
  store().setItem(KEY_CACHE, JSON.stringify({ data, at }))
}

// ---------------------------------------------------------------- refresh

/**
 * Asks the side service for the status. Always resolves to
 * { ok: true, data, at } or { ok: false, code, message }.
 */
export async function requestStatus(page) {
  try {
    const res = await page.request({ method: 'status.get' }, { timeout: 25000 })
    if (res && res.ok && res.data) {
      saveCache(res.data, res.at || Date.now())
      return { ok: true, data: res.data, at: res.at || Date.now() }
    }
    return { ok: false, code: (res && res.code) || ERR.http, message: (res && res.message) || 'Unknown error' }
  } catch (e) {
    // The side service did not answer: Bluetooth off, or the Zepp app is not running.
    return { ok: false, code: ERR.phone, message: 'Phone not reachable' }
  }
}

/** Short, clear text for the status line. Returns { text, color }. */
export function statusLine(result, cachedAt) {
  const since = cachedAt ? '\nshowing data from ' + clock(cachedAt) : ''
  if (!result) return { text: cachedAt ? 'Updated ' + clock(cachedAt) : '', color: C.dim }
  if (result.ok) return { text: 'Updated ' + clock(result.at), color: C.dim }
  switch (result.code) {
    case ERR.auth:
      return { text: 'Wrong token\nfix it in the phone settings', color: C.bad }
    case ERR.locked:
      return { text: 'Locked: too many wrong tokens\ntry again in 5 min', color: C.bad }
    case ERR.offline:
      return { text: 'Server offline' + (since || '\n' + result.message), color: C.bad }
    case ERR.notConfigured:
    case ERR.badUrl:
      return { text: 'Not set up\nopen the app settings on your phone', color: C.warn }
    case ERR.phone:
      return { text: 'Phone not reachable' + since, color: C.warn }
    default:
      return { text: result.message + since, color: C.bad }
  }
}

/**
 * Wires auto-refresh: calls refresh() now and every 60 s while the page is
 * open. Returns a stop function for onDestroy.
 */
export function autoRefresh(refresh) {
  refresh(false)
  const id = setInterval(() => refresh(false), AUTO_REFRESH_MS)
  return () => clearInterval(id)
}
