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
 * 页脚：左边一句标题（可不填）+ 署名日期，右下角小程序码。码是这张图唯一能
 * 带人回到小程序的东西——拼贴是最容易被转到群里的形态，没有码就只是几张照片。
 * 页脚因此比"只写一行署名"高出 94px，全图 1080×1258，仍接近方形。
 */
const poster = require('./poster')
const i18n = require('./i18n')

const W = 1080
const PAD = 28
const GAP = 12
const FOOT = 206
const RADIUS = 20
const AREA = W - PAD * 2
const H = PAD + AREA + FOOT

/** 页脚二维码边长：占图宽 11%，缩到手机屏仍有 40px 以上，扫得出来 */
const CODE = 120
const CODE_R = 22

const MIN_IMAGES = 2
const MAX_IMAGES = 9
/**
 * 免费用户上限 4 张。
 *
 * 拼贴对所有人开放——它是这个应用最容易被转发的形态：一张图里有 4 张照片、
 * 页脚有码，转发一次就等于发一次名片。锁在 4 张既让人尝到味道，
 * 又留了明确的升级理由（9 格才摆得下"这个月"）。
 * 4 张的版面是 2×2，本身就是一个完整好看的方块，不是残废版。
 */
const FREE_MAX = 4

/** 每种张数用几列。3 张不用这张表，单独排版 */
const COLS = { 1: 1, 2: 2, 3: 3, 4: 2, 5: 3, 6: 3, 7: 4, 8: 4, 9: 3 }

function grid(n) {
  const cols = COLS[n] || 3
  return { cols: cols, rows: Math.ceil(n / cols) }
}

/**
 * 当前能选几张。规则只写在这里一处——页面若自己写 `? 9 : 4`，
 * 以后改上限就会漏改一处，变成"免费用户能选 9 张但版面按 4 张画"。
 * @param {boolean} licensed
 */
function maxFor(licensed) {
  return licensed ? MAX_IMAGES : FREE_MAX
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
 * 单行省略。标题限 20 字是够放的，但字号与中英混排的实际宽度只能量：
 * 一个 "W" 顶两个汉字宽，不量就会顶到码上。宁可末尾出省略号，也不换行——
 * 一换行页脚高度就变，整张图的版式跟着动。
 */
function fitText(ctx, text, maxW) {
  const s = String(text || '')
  if (!s) return ''
  if (ctx.measureText(s).width <= maxW) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? s.slice(0, lo) + '…' : ''
}

/**
 * 画一整张拼贴
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array} images 与 cells 等长，缺图的位置放 null
 * @param {{palette:object, sign?:string, title?:string, codeImage?:object, now?:number}} opts
 */
function paint(ctx, images, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  const list = images || []
  const sign = o.sign || i18n.t('collage:brand')
  const title = String(o.title || '').trim()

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

  /* ------------------------------ 页脚 ------------------------------ */
  const lineY = PAD + AREA + 24
  ctx.strokeStyle = C.line
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(PAD, lineY)
  ctx.lineTo(W - PAD, lineY)
  ctx.stroke()

  // 码右对齐压底。白卡 + 圆角裁切：night 那套底色下，一个方白块会像贴纸没撕边
  const codeLeft = W - PAD - CODE
  const codeTop = lineY + 34
  if (o.codeImage) {
    ctx.save()
    ctx.shadowColor = 'rgba(44,39,35,0.10)'
    ctx.shadowBlur = 20
    ctx.shadowOffsetY = 6
    poster.roundRect(ctx, codeLeft, codeTop, CODE, CODE, CODE_R)
    ctx.fillStyle = C.paper
    ctx.fill()
    ctx.restore()

    ctx.save()
    poster.roundRect(ctx, codeLeft, codeTop, CODE, CODE, CODE_R)
    ctx.clip()
    // 码要能扫出来，插值别用最近邻
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(o.codeImage, codeLeft, codeTop, CODE, CODE)
    ctx.restore()
  }

  // 左侧文字块：读的时候从标题 → 署名 → 日期 → 码提示，四级递弱
  const textW = codeLeft - 24 - PAD
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'

  if (title) {
    ctx.font = 'bold 34px sans-serif'
    ctx.fillStyle = C.ink
    ctx.fillText(fitText(ctx, title, textW), PAD, lineY + 58)

    ctx.font = '24px sans-serif'
    ctx.fillStyle = C.muted
    ctx.fillText(fitText(ctx, sign + ' · ' + dateText(o.now), textW), PAD, lineY + 100)
  } else {
    // 没有标题时署名升一格显示：否则左下角只剩一行灰色小字，看着是漏了内容
    ctx.font = '32px sans-serif'
    ctx.fillStyle = C.ink2
    ctx.fillText(fitText(ctx, sign, textW), PAD, lineY + 58)

    ctx.font = '24px sans-serif'
    ctx.fillStyle = C.muted
    ctx.fillText(dateText(o.now), PAD, lineY + 100)
  }

  // 码旁边必须有一句话。一个孤零零的方块，陌生人不知道它是干什么的。
  // 用 ink2 而不是 muted：night 那套底色下 muted 太灰，这行字就废了——
  // 它不是装饰，是"这张图怎么用"的唯一说明。
  if (o.codeImage) {
    ctx.font = '23px sans-serif'
    ctx.fillStyle = C.ink2
    ctx.fillText(fitText(ctx, i18n.t('collage:scan'), textW), PAD, lineY + 148)
  }
}

module.exports = {
  W,
  PAD,
  GAP,
  FOOT,
  RADIUS,
  AREA,
  H,
  CODE,
  CODE_R,
  MIN_IMAGES,
  MAX_IMAGES,
  FREE_MAX,
  COLS,
  grid,
  maxFor,
  cells,
  dateText,
  fitText,
  paint
}
