/**
 * 生成星空娱乐 PWA 图标（纯 Node，无第三方依赖）。
 * 用法：node ./scripts/generate-icons.mjs
 * 输出：public/icons/apple-touch-icon.png（180×180）、public/icons/icon-512.png（512×512）
 * 画面与 public/icons/icon.svg 保持一致：深空径向渐变 + 香槟金光晕 + 四芒星辉。
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = path.join(root, 'public', 'icons')

const SKY = [[0, [0x1e, 0x2b, 0x4d]], [0.55, [0x0f, 0x17, 0x2a]], [1, [0x05, 0x08, 0x14]]]
const HALO = [0xf0, 0xd5, 0x9e]
const STAR_STOPS = [[0, [255, 255, 255]], [0.55, [0xf6, 0xe3, 0xb4]], [1, [0xd5, 0xae, 0x67]]]
const DOTS = [
  [96, 118, 5, 0.85], [408, 96, 4, 0.6], [436, 330, 5, 0.7], [84, 352, 4, 0.55],
  [176, 428, 3.5, 0.5], [352, 430, 4.5, 0.65], [150, 206, 3, 0.45], [372, 214, 3, 0.45],
]
const STARS = [
  { cx: 256, cy: 208, radius: 132, exponent: 0.47, gradient: true, opacity: 1 },
  { cx: 256, cy: 256, radius: 66, exponent: 0.47, gradient: false, opacity: 0.92 },
]

function ramp(stops, t) {
  const clamped = Math.min(1, Math.max(0, t))
  for (let index = 1; index < stops.length; index++) {
    const [stop, color] = stops[index]
    if (clamped <= stop) {
      const [prevStop, prevColor] = stops[index - 1]
      const ratio = (clamped - prevStop) / (stop - prevStop || 1)
      return color.map((channel, i) => prevColor[i] + (channel - prevColor[i]) * ratio)
    }
  }
  return stops.at(-1)[1]
}

function blend(base, color, alpha) {
  return base.map((channel, i) => channel + (color[i] - channel) * alpha)
}

function sample(x, y) {
  let color = ramp(SKY, Math.hypot(x - 256, y - 194.6) / 399.4)

  const haloDistance = Math.hypot(x - 256, y - 256)
  if (haloDistance < 210) color = blend(color, HALO, 0.55 * (1 - haloDistance / 210))

  for (const [cx, cy, radius, opacity] of DOTS) {
    const distance = Math.hypot(x - cx, y - cy)
    if (distance < radius) color = blend(color, [255, 255, 255], opacity)
  }

  for (const star of STARS) {
    const dx = Math.abs(x - star.cx) / star.radius
    const dy = Math.abs(y - star.cy) / star.radius
    if (dx > 1 || dy > 1) continue
    if (Math.pow(dx, star.exponent) + Math.pow(dy, star.exponent) > 1) continue
    const fill = star.gradient
      ? ramp(STAR_STOPS, ((x - star.cx) / star.radius + (y - star.cy) / star.radius + 2) / 4)
      : [255, 255, 255]
    color = blend(color, fill, star.opacity)
  }

  return color
}

function render(size) {
  const samples = 3
  const pixels = Buffer.alloc(size * size * 4)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = ((px + (sx + 0.5) / samples) / size) * 512
          const y = ((py + (sy + 0.5) / samples) / size) * 512
          const [cr, cg, cb] = sample(x, y)
          r += cr
          g += cg
          b += cb
        }
      }
      const total = samples * samples
      const offset = (py * size + px) * 4
      pixels[offset] = Math.round(r / total)
      pixels[offset + 1] = Math.round(g / total)
      pixels[offset + 2] = Math.round(b / total)
      pixels[offset + 3] = 255
    }
  }
  return pixels
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

mkdirSync(outDir, { recursive: true })
for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-512.png', 512]]) {
  const file = path.join(outDir, name)
  writeFileSync(file, encodePng(size, render(size)))
  console.log(`generated ${path.relative(root, file)} (${size}×${size})`)
}
