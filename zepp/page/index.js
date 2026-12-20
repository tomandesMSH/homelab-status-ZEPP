// Overview: host name, status line, temperature + uptime tiles,
// CPU / RAM / disk bars, Refresh and Containers buttons.
// The page scrolls vertically when it is taller than the screen.
import { BasePage } from '@zeppos/zml/base-page'
import { prop, align, text_style } from '@zos/ui'
import { push } from '@zos/router'
import { showToast } from '@zos/interaction'
import {
  ERR,
  countRunning,
  formatTemp,
  formatUptime,
  formatUsed,
  level,
  tempLevel,
} from '../shared/status'
import {
  BOTTOM_PAD,
  C,
  CW,
  TOP,
  W,
  X,
  autoRefresh,
  button,
  hideStatusBar,
  loadCache,
  px,
  rect,
  requestStatus,
  statusLine,
  text,
  widgetBag,
} from './common'

const ROW_H = px(70) // label line + bar + spacing
const BAR_H = px(12)

function barRows(data) {
  const rows = [
    {
      label: data ? 'CPU' + (data.load != null ? ' · load ' + data.load.toFixed(2) : '') : 'CPU',
      p: data ? data.cpu : null,
    },
    {
      label: 'RAM' + (data && data.ramTotal ? ' · ' + formatUsed(data.ramUsed, data.ramTotal) : ''),
      p: data ? data.ram : null,
    },
  ]
  const disks = data && data.disks && data.disks.length ? data.disks : [{ m: 'Disk', p: null }]
  disks.forEach((d) => rows.push({ label: d.m + (d.t ? ' · ' + formatUsed(d.u, d.t) : ''), p: d.p }))
  return rows
}

Page(
  BasePage({
    onInit() {
      this.alive = true
      this.busy = false
      this.result = null
      hideStatusBar()
    },

    build() {
      let y = TOP
      this.host = text({ x: X, y, w: CW, h: px(46), text_size: px(34), align_h: align.CENTER_H, text: 'Homelab' })
      y += px(46)
      this.statusBox = { x: X, y, w: CW, h: px(58) }
      this.status = text({
        ...this.statusBox,
        text_size: px(21),
        color: C.dim,
        align_h: align.CENTER_H,
        text_style: text_style.WRAP,
        text: 'Loading…',
      })
      y += px(58) + px(8)

      // Temperature and uptime tiles.
      const gap = px(12)
      const tileW = Math.floor((CW - gap) / 2)
      const tileH = px(92)
      const tile = (x, caption) => {
        rect({ x, y, w: tileW, h: tileH, radius: px(18), color: C.card })
        const value = text({ x, y: y + px(8), w: tileW, h: px(48), text_size: px(34), align_h: align.CENTER_H, text: '–' })
        text({ x, y: y + px(54), w: tileW, h: px(30), text_size: px(20), color: C.dim, align_h: align.CENTER_H, text: caption })
        return value
      }
      this.temp = tile(X, 'CPU temp')
      this.uptime = tile(X + tileW + gap, 'uptime')
      y += tileH + px(18)

      // Bars + buttons are rebuilt when the number of disks changes.
      this.sectionY = y
      this.section = widgetBag()
      this.rowCount = 0

      const cached = loadCache()
      this.cached = cached
      this.render(cached ? cached.data : null, false)
      this.showStatus()

      this.stop = autoRefresh((manual) => this.refresh(manual))
    },

    buildSection(rows) {
      this.section.clear()
      this.rowCount = rows.length
      let y = this.sectionY
      this.bars = rows.map(() => {
        const label = this.section.add(text({ x: X, y, w: CW - px(70), h: px(34), text_size: px(23), color: C.dim, text: '' }))
        const value = this.section.add(
          text({ x: X + CW - px(90), y, w: px(90), h: px(34), text_size: px(26), align_h: align.RIGHT, text: '–' }),
        )
        const barY = y + px(40)
        this.section.add(rect({ x: X, y: barY, w: CW, h: BAR_H, radius: Math.round(BAR_H / 2), color: C.track }))
        const fill = this.section.add(rect({ x: X, y: barY, w: 0, h: BAR_H, radius: Math.round(BAR_H / 2), color: C.ok }))
        y += ROW_H
        return { label, value, fill, barY }
      })

      y += px(6)
      const gap = px(12)
      const bw = Math.floor((CW - gap) / 2)
      const bh = px(64)
      this.refreshBtn = button({
        x: X, y, w: bw, h: bh, text: 'Refresh', primary: true,
        onTap: () => this.refresh(true),
      })
      this.section.add(this.refreshBtn.widget)
      this.ctrBtn = button({
        x: X + bw + gap, y, w: bw, h: bh, text: 'Containers', text_size: px(22),
        onTap: () => push({ url: 'page/containers' }),
      })
      this.section.add(this.ctrBtn.widget)
      if (this.busy) this.refreshBtn.setEnabled(false)
      // Invisible spacer so the buttons can be scrolled clear of the round bezel.
      this.section.add(rect({ x: 0, y: y + bh, w: W, h: BOTTOM_PAD, color: C.bg }))
    },

    render(data, stale) {
      const rows = barRows(data)
      if (rows.length !== this.rowCount) this.buildSection(rows)

      this.host.setProperty(prop.TEXT, data ? data.host : 'Homelab')
      this.temp.setProperty(prop.MORE, {
        text: data ? formatTemp(data.temp) : '–',
        color: stale || !data || data.temp == null ? C.dim : tempColor(data.temp),
      })
      this.uptime.setProperty(prop.MORE, { text: data ? formatUptime(data.up) : '–', color: stale ? C.dim : C.text })

      rows.forEach((r, i) => {
        const b = this.bars[i]
        b.label.setProperty(prop.TEXT, r.label)
        b.value.setProperty(prop.MORE, { text: r.p == null ? '–' : r.p + '%', color: stale ? C.dim : C.text })
        const w = r.p == null ? 0 : Math.max(r.p > 0 ? BAR_H : 0, Math.round((CW * r.p) / 100))
        b.fill.setProperty(prop.MORE, {
          x: X, y: b.barY, w, h: BAR_H, radius: Math.round(BAR_H / 2),
          color: stale ? C.stale : C[level(r.p)],
        })
      })

      const ctr = data && data.ctr
      this.ctrBtn.widget.setProperty(prop.TEXT, ctr ? 'Containers ' + countRunning(ctr) + '/' + ctr.length : 'Containers')
    },

    showStatus() {
      const s = this.busy && !this.result ? { text: 'Refreshing…', color: C.dim } : statusLine(this.result, this.cached && this.cached.at)
      this.status.setProperty(prop.MORE, { ...this.statusBox, text: s.text, color: s.color })
    },

    async refresh(manual) {
      if (this.busy || !this.alive) return
      this.busy = true
      this.refreshBtn.setEnabled(false)
      if (manual) this.status.setProperty(prop.MORE, { ...this.statusBox, text: 'Refreshing…', color: C.dim })
      const result = await requestStatus(this)
      this.busy = false
      if (!this.alive) return
      this.refreshBtn.setEnabled(true)
      this.result = result
      if (result.ok) {
        this.cached = { data: result.data, at: result.at }
        this.render(result.data, false)
      } else {
        // Keep the last data on screen, greyed out, so it is clearly old.
        this.render(this.cached ? this.cached.data : null, true)
        if (manual && result.code !== ERR.auth && result.code !== ERR.offline) showToast({ content: result.message })
      }
      this.showStatus()
    },

    onDestroy() {
      this.alive = false
      if (this.stop) this.stop()
    },
  }),
)

function tempColor(c) {
  return C[tempLevel(c)]
}
