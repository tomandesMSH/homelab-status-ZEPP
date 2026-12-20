// Generates assets/common.{r,s}/icon.png: a three-unit server rack with
// status LEDs on a dark circle. No dependencies; run with `npm run icon`.
import { writeFileSync, mkdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const SIZE = 248
const BG = [0x1c, 0x1c, 0x1e]
const UNIT = [0x3a, 0x3a, 0x3c]
const SLOT = [0x2c, 0x2c, 0x2e]
const LEDS = [[0x30, 0xd1, 0x58], [0x30, 0xd1, 0x58], [0xff, 0xb3, 0x40]]

const c = SIZE / 2
const r = SIZE / 2 - 1
const unitW = 140
const unitH = 36
const gap = 10
const x0 = Math.round(c - unitW / 2)
const y0 = Math.round(c - (3 * unitH + 2 * gap) / 2)

function inRound(x, y, rx, ry, w, h, rad) {
  if (x < rx || y < ry || x >= rx + w || y >= ry + h) return false
  const cx = Math.min(Math.max(x, rx + rad), rx + w - rad)
  const cy = Math.min(Math.max(y, ry + rad), ry + h - rad)
  return Math.hypot(x - cx, y - cy) <= rad
}

const px = Buffer.alloc(SIZE * SIZE * 4)
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4
    const d = Math.hypot(x + 0.5 - c, y + 0.5 - c)
    const alpha = Math.max(0, Math.min(1, r - d + 0.5))
    let rgb = BG
    for (let u = 0; u < 3; u++) {
      const uy = y0 + u * (unitH + gap)
      if (inRound(x, y, x0, uy, unitW, unitH, 8)) {
        rgb = UNIT
        if (inRound(x, y, x0 + 14, uy + 14, 70, 8, 4)) rgb = SLOT
        if (Math.hypot(x - (x0 + unitW - 22), y - (uy + unitH / 2)) <= 7) rgb = LEDS[u]
      }
    }
    px[i] = rgb[0]
    px[i + 1] = rgb[1]
    px[i + 2] = rgb[2]
    px[i + 3] = Math.round(alpha * 255)
  }
}

const crcTable = Array.from({ length: 256 }, (_, k) => {
  let v = k
  for (let j = 0; j < 8; j++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1
  return v >>> 0
})
const crc32 = (buf) => {
  let v = 0xffffffff
  for (const b of buf) v = crcTable[(v ^ b) & 0xff] ^ (v >>> 8)
  return (v ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE)
for (let y = 0; y < SIZE; y++) px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8
ihdr[9] = 6
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

for (const dir of ['assets/common.r', 'assets/common.s']) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(dir + '/icon.png', png)
}
console.log('wrote assets/common.{r,s}/icon.png')
