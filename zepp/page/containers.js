// Container list: a coloured dot, the name and the state for each container.
// Problems (stopped, unhealthy) are listed first. Scrolls when long.
import { BasePage } from '@zeppos/zml/base-page'
import { createWidget, widget, prop, align, text_style } from '@zos/ui'
import { showToast } from '@zos/interaction'
import { ERR, containerLabel, containerLevel, countRunning, sortContainers } from '../shared/status'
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

const ROW_H = px(62)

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
      this.title = text({ x: X, y, w: CW, h: px(46), text_size: px(32), align_h: align.CENTER_H, text: 'Containers' })
      y += px(46)
      this.summary = text({ x: X, y, w: CW, h: px(34), text_size: px(24), color: C.dim, align_h: align.CENTER_H, text: '' })
      y += px(34)
      this.statusBox = { x: X, y, w: CW, h: px(56) }
      this.status = text({
        ...this.statusBox,
        text_size: px(21),
        color: C.dim,
        align_h: align.CENTER_H,
        text_style: text_style.WRAP,
        text: 'Loading…',
      })
      y += px(56) + px(6)
      this.listY = y
      this.list = widgetBag()

      this.cached = loadCache()
      this.render(this.cached ? this.cached.data : null, false)
      this.showStatus()
      this.stop = autoRefresh((manual) => this.refresh(manual))
    },

    render(data, stale) {
      this.list.clear()
      let y = this.listY
      const add = (w) => this.list.add(w)

      const ctr = data ? data.ctr : null
      if (!data) {
        this.summary.setProperty(prop.TEXT, '')
      } else if (!ctr) {
        this.summary.setProperty(prop.TEXT, 'Docker not available')
        const why = (data.err || []).filter((e) => /docker/i.test(e))[0] || 'The server could not read the container list.'
        add(text({ x: X, y, w: CW, h: px(90), text_size: px(22), color: C.dim, align_h: align.CENTER_H, text_style: text_style.WRAP, text: why }))
        y += px(96)
      } else if (!ctr.length) {
        this.summary.setProperty(prop.TEXT, 'No containers')
      } else {
        this.summary.setProperty(prop.TEXT, countRunning(ctr) + ' of ' + ctr.length + ' running')
        const dot = px(16)
        sortContainers(ctr).forEach((c, i) => {
          const lvl = containerLevel(c)
          if (i > 0) add(rect({ x: X, y, w: CW, h: 1, color: C.track }))
          add(
            createWidget(widget.CIRCLE, {
              center_x: X + Math.round(dot / 2) + px(4),
              center_y: y + Math.round(ROW_H / 2),
              radius: Math.round(dot / 2),
              color: stale ? C.stale : C[lvl],
            }),
          )
          const nameX = X + dot + px(16)
          const stateW = px(118)
          add(text({ x: nameX, y, w: CW - (nameX - X) - stateW, h: ROW_H, text_size: px(25), color: stale ? C.dim : C.text, text: c.n }))
          add(
            text({
              x: X + CW - stateW, y, w: stateW, h: ROW_H, text_size: px(21), align_h: align.RIGHT,
              color: stale ? C.dim : lvl === 'ok' ? C.dim : C[lvl], text: containerLabel(c),
            }),
          )
          y += ROW_H
        })
      }

      y += px(14)
      const bw = Math.round(CW * 0.7)
      const bh = px(64)
      this.refreshBtn = button({
        x: Math.round((W - bw) / 2), y, w: bw, h: bh, text: 'Refresh', primary: true,
        onTap: () => this.refresh(true),
      })
      if (this.busy) this.refreshBtn.setEnabled(false)
      add(this.refreshBtn.widget)
      add(rect({ x: 0, y: y + bh, w: W, h: BOTTOM_PAD, color: C.bg }))
    },

    showStatus() {
      const s = statusLine(this.result, this.cached && this.cached.at)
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
      this.result = result
      if (result.ok) this.cached = { data: result.data, at: result.at }
      // Rebuilding creates a fresh, enabled Refresh button.
      this.render(this.cached ? this.cached.data : null, !result.ok)
      if (!result.ok && manual && result.code !== ERR.auth && result.code !== ERR.offline) showToast({ content: result.message })
      this.showStatus()
    },

    onDestroy() {
      this.alive = false
      if (this.stop) this.stop()
    },
  }),
)
