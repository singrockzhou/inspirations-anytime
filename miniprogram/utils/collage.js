/**
 * 多图拼贴：把几张照片拼成一张方图
 *
 * 与成册的区别：成册是"很多页"，拼贴是"一张"。所以这里没有分页、没有进度、
 * 没有串行保存——一次画完、一次导出。真正的复杂度在**格子怎么切**：
 * 3 张用均分三列会变成三条细长条，所以 3 张单独走"上二下一"的版式。
 *
 * 画布固定 1080 宽。这个尺寸不是随手定的：1080 是朋友圈九宫格单图的常见像素，
 * 直接导出 1:1 画布（dpr 固定 1），不做倍率换算，也就没有位图预算问题。
 *
 * 页脚只留一行署名：拼贴是给人看的照片，页脚比成册更轻。
 */
const poster = require('./poster')
const i18n = require('./i18n')

const W = 1080
const PAD = 28
const GAP = 12
const FOOT = 112
const RADIUS = 20
const AREA = W - PAD * 2
const H = PAD + AREA + FOOT

const MIN_IMAGES = 2
const MAX_IMAGES = 9

/** 每种张数用几列。3 张不用这张表，单独排版 */
const COLS = { 1: 1, 2: 2, 3: 3, 4: 2, 5: 3, 6: 3, 7: 4, 8: 4, 9: 3 }

function grid(n) {
  const cols = COLS[n] || 3
  return { cols: cols, rows: Math.ceil(n / cols) }
}

/**
 * 每张照片的格子（画布坐标）。最后一排不满时整体居中，
 * 不补空白格——补一个同色块会让人以为"本来还想放一张"。
 * @param {number} n 1–9
 * @returns {Array<{x:number,y:number,w:number,h:number}>}
 */
function cells(n) {
  const total = Math.max(0, Math.floor(n || 0))
  if (!total) return []

  // 3 张：上二下一。均分三列会得到三条 336×1024 的细条，照片全被裁成竖缝
  if (total === 3) {
    const w2 = (AREA - GAP) / 2
    const h2 = (AREA - GAP) / 2
    return [
      { x: PAD, y: PAD, w: w2, h: h2 },
      { x: PAD + w2 + GAP, y: PAD, w: w2, h: h2 },
      { x: PAD, y: PAD + h2 + GAP, w: AREA, h: h2 }
    ]
  }

  const g = grid(total)
  const cw = (AREA - GAP * (g.cols - 1)) / g.cols
  const ch = (AREA - GAP * (g.rows - 1)) / g.rows
  const out = []
  for (let i = 0; i < total; i++) {
    const r = Math.floor(i / g.cols)
    const c = i % g.cols
    const inRow = r === g.rows - 1 ? total - r * g.cols : g.cols
    const offset = ((g.cols - inRow) * (cw + GAP)) / 2
    out.push({ x: PAD + offset + c * (cw + GAP), y: PAD + r * (ch + GAP), w: cw, h: ch })
  }
  return out
}

function dateText(ts) {
  const d = new Date(ts || Date.now())
  const pad = n => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate())
}

/**
 * 画一整张拼贴
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array} images 与 cells 等长，缺图的位置放 null
 * @param {{palette:object, sign?:string, now?:number}} opts
 */
function paint(ctx, images, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  const list = images || []

  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, W, H)

  cells(list.length).forEach((box, i) => {
    const img = list[i]
    ctx.save()
    poster.roundRect(ctx, box.x, box.y, box.w, box.h, RADIUS)
    ctx.clip()
    if (img) {
      poster.drawCover(ctx, img, box.x, box.y, box.w, box.h)
    } else {
      // 某张读不出来：留一块米色，不留白洞
      ctx.fillStyle = C.tag
      ctx.fillRect(box.x, box.y, box.w, box.h)
    }
    ctx.restore()
  })

  // 页脚：左署名 / 右日期。分隔线用 color.line 的最淡一档
  const lineY = PAD + AREA + 28
  ctx.strokeStyle = C.line
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(PAD, lineY)
  ctx.lineTo(W - PAD, lineY)
  ctx.stroke()

  const footY = lineY + 46
  ctx.font = '28px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = C.ink2
  ctx.fillText(o.sign || i18n.t('collage:brand'), PAD, footY)

  ctx.textAlign = 'right'
  ctx.fillStyle = C.muted
  ctx.fillText(dateText(o.now), W - PAD, footY)
}

module.exports = {
  W,
  PAD,
  GAP,
  FOOT,
  RADIUS,
  AREA,
  H,
  MIN_IMAGES,
  MAX_IMAGES,
  COLS,
  grid,
  cells,
  dateText,
  paint
}
