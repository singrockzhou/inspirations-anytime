/**
 * 成册导出：把记录排成一本图册，逐页画、逐页存相册
 *
 * 为什么单独一个模块：单条成图（poster.js）是"一张图一个用途"，成册是"一串图一个产物"。
 * 两者的差别不在绘制，在**编排**——分页、串行、进度、可中断、失败不连坐。
 * 绘制全部复用 poster 的 measure/paint，一行都不重写：线上跑了半年的版式，
 * 成册里再抄一遍就会出现"单张好看、成册里变了样"的分裂。
 *
 * 三条硬约束（都是实测出来的，不是设计偏好）：
 *   1) 逐张串行。40 张并发存相册会 OOM（G0 实测 0 告警是串行的结果）
 *   2) 每张导出后立刻把画布缩到 1px。否则位图累积，20 张后必崩
 *   3) 成册的 dpr 上限 2.0。成册是翻看用途，1.9M 像素/页够了；
 *      单条成图保留 3 倍，因为它是拿来发朋友圈的，糊了会被投诉
 *
 * 记录页**不画小程序码**：成册是给用户自己留的，每页一个码太吵。
 * 码只画在封面右下角——那才是别人会看到的那一页。
 */
const poster = require('./poster')
const i18n = require('./i18n')

const WIDTH = poster.WIDTH
const PAD = poster.PAD

/** 单次上限：G0 实测 40 条约 27 秒，50 条约 33 秒；再多用户会以为死机 */
const MAX_RECORDS = 50
/** 未买断时导出的上限页数：封面 + 目录 + 第 1 条 */
const FREE_PAGES = 3
/** 成册的 dpr 上限，见文件头第 3 条 */
const DPR_CAP = 2

const COVER_H = 1000
const LOCK_H = 900
const TOC_ROW = 64
const TOC_HEAD = 200
const TOC_TAIL = 120
/** 目录每页最多几行：50 条挤在一页会拉成一条 3500px 的长条，翻起来不像"目录" */
const TOC_PER_PAGE = 20

/* ------------------------------ 纯函数（可离线测） ------------------------------ */

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function dateFull(ts) {
  const d = new Date(ts || 0)
  return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate())
}

function dateShort(ts) {
  const d = new Date(ts || 0)
  return pad2(d.getMonth() + 1) + '.' + pad2(d.getDate())
}

/** 压成一行再截断：目录里一行放不下换行，换行会把行高挤乱 */
function truncate(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (s.length <= n) return s
  return s.slice(0, Math.max(1, n - 1)) + '…'
}

/**
 * 选记录：范围 + 标签，按时间倒序，截到上限
 * @param {Array} records
 * @param {{scope?:'all'|'d7'|'d30', tag?:string, now?:number}} opts
 * @returns {{list:Array, total:number, capped:boolean}}
 */
function pick(records, opts) {
  const o = opts || {}
  const now = typeof o.now === 'number' ? o.now : Date.now()
  const days = o.scope === 'd7' ? 7 : o.scope === 'd30' ? 30 : 0
  const from = days ? now - days * 86400000 : 0

  let arr = (records || []).filter(r => r && !r.archivedAt)
  if (from) arr = arr.filter(r => (r.createdAt || 0) >= from)
  if (o.tag) arr = arr.filter(r => (r.tags || []).indexOf(o.tag) >= 0)

  // 页面的 list() 已经是倒序，但 pick 可能被别处直接调用（比如测试、将来的分享入口），
  // 排序放在这里才不依赖调用方
  arr.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))

  return {
    list: arr.slice(0, MAX_RECORDS),
    total: arr.length,
    capped: arr.length > MAX_RECORDS
  }
}

/** 封面要用的那几行数：条数、跨度、类型分布 */
function summarize(list) {
  const arr = list || []
  const byType = { text: 0, voice: 0, photo: 0 }
  arr.forEach(r => {
    const k = r.type === 'voice' ? 'voice' : r.type === 'photo' ? 'photo' : 'text'
    byType[k]++
  })
  const times = arr.map(r => r.createdAt || 0).filter(Boolean)
  return {
    n: arr.length,
    from: times.length ? Math.min.apply(null, times) : 0,
    to: times.length ? Math.max.apply(null, times) : 0,
    byType: byType
  }
}

function spanText(meta) {
  if (!meta || !meta.n) return ''
  if (!meta.from) return ''
  const a = dateFull(meta.from)
  const b = dateFull(meta.to)
  return a === b ? a : a + ' — ' + b
}

/**
 * 分页：封面 → 目录 → 每条一页 →（未买断时）锁页
 * @param {Array} list pick 出来的记录
 * @param {{licensed?:boolean}} opts
 * @returns {Array<{kind:string}>}
 */
function buildPages(list, opts) {
  const o = opts || {}
  const arr = list || []
  if (!arr.length) return []

  const pages = []
  pages.push({ kind: 'cover', meta: summarize(arr) })

  // 目录按 20 行一段切开：条数多的时候一页目录会变成一条很长的窄图，
  // 既不像"目录"，也让后面的记录页显得突兀
  const rows = arr.map((r, i) => ({
    i: i + 1,
    date: dateShort(r.createdAt),
    text: truncate(r.content, 16) || i18n.t('poster:photo_note', { n: (r.mediaPaths || []).length || 1 })
  }))
  const tocTotalRaw = Math.max(1, Math.ceil(rows.length / TOC_PER_PAGE))
  // 未买断只给一页目录：预览是让人看清"这册子长什么样"，
  // 不是把 50 条目录全送出去。否则免费版就成了"目录全给、正文锁住"
  const tocTotal = o.licensed ? tocTotalRaw : 1
  for (let p = 0; p < tocTotal; p++) {
    pages.push({
      kind: 'toc',
      n: arr.length,
      part: p + 1,
      parts: tocTotal,
      rows: rows.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
    })
  }

  if (o.licensed) {
    arr.forEach(r => pages.push({ kind: 'record', record: r }))
    return pages
  }

  // 未买断：封面 + 目录 + 前 (FREE_PAGES - 2) 条，再跟一张锁页。
  // 计划原写"前 2 页"，落地多给一条：只给封面和目录的话，
  // 预览里一条正文都没有，看不出成册长什么样，反而没有说服力。
  const head = arr.slice(0, Math.max(0, FREE_PAGES - 2))
  head.forEach(r => pages.push({ kind: 'record', record: r }))
  pages.push({ kind: 'lock', rest: arr.length - head.length, total: arr.length })
  return pages
}

function tocHeight(rows) {
  const n = (rows || []).length
  return Math.max(620, TOC_HEAD + n * TOC_ROW + TOC_TAIL)
}

/** 除记录页外，其余页面的固定高度（记录页的高度要 measure 才知道） */
function pageHeight(page) {
  if (!page) return 0
  if (page.kind === 'cover') return COVER_H
  if (page.kind === 'toc') return tocHeight(page.rows)
  if (page.kind === 'lock') return LOCK_H
  return 0
}

/* ------------------------------ 画固定页 ------------------------------ */

function wash(ctx, h, C) {
  const col = C || poster.COLOR
  ctx.fillStyle = col.bg
  ctx.fillRect(0, 0, WIDTH, h)
  // 与单张成图同一条顶部暖晕：成册和单张放在一起时才不像两个产品
  const grad = ctx.createLinearGradient(0, 0, 0, 300)
  grad.addColorStop(0, col.glow)
  grad.addColorStop(1, poster.fade(col.bg))
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, WIDTH, 300)
}

function textLeft(ctx, s, x, y, font, color) {
  ctx.font = font
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = color
  ctx.fillText(s, x, y)
}

function textRight(ctx, s, x, y, font, color) {
  ctx.font = font
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = color
  ctx.fillText(s, x, y)
}

function paintCover(ctx, page, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  const meta = page.meta || { n: 0, byType: { text: 0, voice: 0, photo: 0 } }
  wash(ctx, COVER_H, C)

  textLeft(ctx, i18n.t('album:cover_kicker'), PAD, 120, '26px sans-serif', C.ink2)
  textLeft(ctx, i18n.t('album:cover_title'), PAD, 210, '54px sans-serif', C.ink)
  textLeft(ctx, spanText(meta), PAD, 268, '28px sans-serif', C.ink2)

  ctx.strokeStyle = C.line
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(PAD, 400)
  ctx.lineTo(WIDTH - PAD, 400)
  ctx.stroke()

  textLeft(ctx, i18n.t('album:cover_count', { n: meta.n }), PAD, 500, '72px sans-serif', C.ink)
  textLeft(
    ctx,
    i18n.t('album:cover_types', {
      a: meta.byType.text,
      b: meta.byType.voice,
      c: meta.byType.photo
    }),
    PAD,
    566,
    '26px sans-serif',
    C.ink2
  )

  ctx.strokeStyle = C.line
  ctx.beginPath()
  ctx.moveTo(PAD, COVER_H - 190)
  ctx.lineTo(WIDTH - PAD, COVER_H - 190)
  ctx.stroke()

  textLeft(ctx, o.sign || i18n.t('album:brand'), PAD, COVER_H - 130, '26px sans-serif', C.ink2)
  textRight(ctx, i18n.t('album:cover_made', { d: dateFull(o.now || Date.now()) }), WIDTH - PAD, COVER_H - 130, '26px sans-serif', C.muted)

  // 码只出现在封面：拿到这本册子的人是没见过这个小程序的
  if (o.codeImage) {
    const size = poster.CODE_SIZE
    const codeY = COVER_H - 130 - size - 40
    ctx.drawImage(o.codeImage, WIDTH - PAD - size, codeY, size, size)
    textRight(ctx, i18n.t('album:scan'), WIDTH - PAD - size - 24, codeY + size / 2, '24px sans-serif', C.ink2)
  }
}

function paintToc(ctx, page, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  const rows = page.rows || []
  const H = tocHeight(rows)
  wash(ctx, H, C)

  const title =
    page.parts > 1
      ? i18n.t('album:toc_part', { a: page.part || 1, b: page.parts })
      : i18n.t('album:toc_title')
  textLeft(ctx, title, PAD, 110, '42px sans-serif', C.ink)
  textRight(ctx, i18n.t('album:toc_count', { n: page.n || rows.length }), WIDTH - PAD, 118, '26px sans-serif', C.ink2)

  let y = TOC_HEAD
  rows.forEach(row => {
    textLeft(ctx, pad2(row.i), PAD, y, '26px sans-serif', C.accent)
    textLeft(ctx, row.date, PAD + 78, y, '26px sans-serif', C.ink2)
    textLeft(ctx, row.text, PAD + 200, y, '26px sans-serif', C.ink)
    y += TOC_ROW
    // 行之间细线：40 行挤在一起时，没有分隔线会串行
    ctx.strokeStyle = C.soft
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(PAD, y - TOC_ROW / 2 + 12)
    ctx.lineTo(WIDTH - PAD, y - TOC_ROW / 2 + 12)
    ctx.stroke()
  })
}

function paintLock(ctx, page, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  wash(ctx, LOCK_H, C)

  textLeft(ctx, i18n.t('album:lock_title', { n: page.rest }), PAD, 300, '48px sans-serif', C.ink)
  textLeft(ctx, i18n.t('album:lock_text', { n: page.total }), PAD, 380, '28px sans-serif', C.ink2)

  // 三条虚线代表"被盖住的那几页"，比一整块色块更少压迫感
  const boxTop = 470
  const boxH = 220
  ctx.strokeStyle = C.line
  ctx.lineWidth = 2
  ctx.strokeRect(PAD, boxTop, WIDTH - PAD * 2, boxH)
  for (let i = 1; i <= 3; i++) {
    const y = boxTop + (boxH / 4) * i
    ctx.beginPath()
    ctx.moveTo(PAD + 30, y)
    ctx.lineTo(WIDTH - PAD - 30, y)
    ctx.stroke()
  }
  textLeft(ctx, i18n.t('album:lock_hint'), PAD, LOCK_H - 160, '26px sans-serif', C.ink2)
  textRight(ctx, i18n.t('album:cover_made', { d: dateFull(o.now || Date.now()) }), WIDTH - PAD, LOCK_H - 160, '26px sans-serif', C.muted)
}

/* ------------------------------ 渲染与导出 ------------------------------ */

function loadOne(promise) {
  return promise && typeof promise.then === 'function' ? promise : Promise.resolve(promise)
}

/**
 * 把一页画到画布上，返回 {height, dpr}
 * @param {{canvas:object, ctx:object}} view
 * @param {object} page buildPages 的一页
 * @param {{baseDpr?:number, codeImage?:object, now?:number}} opts
 */
function renderPage(view, page, opts) {
  const o = opts || {}
  const canvas = view.canvas
  const ctx = view.ctx
  const baseDpr = o.baseDpr || 2

  if (page && page.kind === 'record') {
    const rec = page.record
    const srcs = rec.type === 'photo' ? poster.pathsOf(rec) : []
    return Promise.all([poster.loadImages(canvas, srcs), poster.loadBrand(canvas)]).then(res => {
      const images = res[0]
      const brandImage = res[1]

      // 先在 1 倍下量高，再按量出来的高度定倍率——顺序与「做成图」一致
      canvas.width = WIDTH
      canvas.height = 1600
      ctx.setTransform(1, 0, 0, 1, 0, 0)

      const layout = poster.measure(ctx, rec, { images: images, codeImage: null })
      const H = layout.height
      const dpr = Math.min(poster.fitDpr(H, baseDpr), DPR_CAP)

      canvas.width = Math.round(WIDTH * dpr)
      canvas.height = Math.round(H * dpr)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.scale(dpr, dpr)

      poster.paint(ctx, rec, layout, {
        images: images,
        brandImage: brandImage,
        codeImage: null,
        palette: o.palette,
        sign: o.sign
      })
      return { height: H, dpr: dpr }
    })
  }

  const H = pageHeight(page) || COVER_H
  canvas.width = WIDTH
  canvas.height = 1600
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  const dpr = Math.min(poster.fitDpr(H, baseDpr), DPR_CAP)
  canvas.width = Math.round(WIDTH * dpr)
  canvas.height = Math.round(H * dpr)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.scale(dpr, dpr)

  if (page && page.kind === 'cover') paintCover(ctx, page, o)
  else if (page && page.kind === 'toc') paintToc(ctx, page, o)
  else if (page && page.kind === 'lock') paintLock(ctx, page, o)

  return Promise.resolve({ height: H, dpr: dpr })
}

function toTempFile(canvas, size) {
  return new Promise((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas: canvas,
      x: 0,
      y: 0,
      width: WIDTH,
      height: size.height,
      destWidth: Math.round(WIDTH * size.dpr),
      destHeight: Math.round(size.height * size.dpr),
      fileType: 'jpg',
      quality: 0.9,
      success: res => resolve(res.tempFilePath),
      fail: err => reject(err || new Error('canvasToTempFilePath failed'))
    })
  })
}

/**
 * 逐页导出。串行，不是并行——这一点是硬约束，不要"优化"成 Promise.all。
 * @param {{canvas:object, ctx:object}} view
 * @param {Array} pages
 * @param {{baseDpr?:number, codeImage?:object, now?:number,
 *          onProgress?:function, shouldStop?:function,
 *          save?:function(string):Promise}} opts save 负责把临时文件落到相册
 * @returns {Promise<{done:number, failed:number, stopped:boolean, total:number}>}
 */
function exportAll(view, pages, opts) {
  const o = opts || {}
  const list = pages || []
  const onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {}
  const shouldStop = typeof o.shouldStop === 'function' ? o.shouldStop : function () { return false }
  const save = typeof o.save === 'function' ? o.save : null

  let done = 0
  let failed = 0
  let stopped = false
  let i = 0

  function step() {
    if (i >= list.length) return Promise.resolve({ done: done, failed: failed, stopped: stopped, total: list.length })
    if (shouldStop()) {
      stopped = true
      return Promise.resolve({ done: done, failed: failed, stopped: stopped, total: list.length })
    }

    const page = list[i]
    onProgress({ phase: 'start', index: i, done: done, total: list.length, kind: page && page.kind })

    return loadOne(renderPage(view, page, o))
      .then(size => toTempFile(view.canvas, size))
      .then(path => (save ? save(path, page) : null))
      .then(() => {
        done++
      })
      .catch(err => {
        failed++
        console.warn('[album] 第 ' + (i + 1) + ' 页失败', err)
      })
      .then(() => {
        // 每页用完立刻放掉位图。40 张不释放的话，十几张之后就是 OOM
        try {
          view.canvas.width = 1
          view.canvas.height = 1
        } catch (e) {
          /* 画布已销毁也无所谓，下一轮 renderPage 会重建 */
        }
        onProgress({ phase: 'done', index: i, done: done, total: list.length, kind: page && page.kind })
        i++
        return step()
      })
  }

  return step()
}

module.exports = {
  MAX_RECORDS,
  FREE_PAGES,
  DPR_CAP,
  COVER_H,
  LOCK_H,
  TOC_PER_PAGE,
  dateFull,
  dateShort,
  truncate,
  pick,
  summarize,
  spanText,
  buildPages,
  pageHeight,
  tocHeight,
  paintCover,
  paintToc,
  paintLock,
  renderPage,
  exportAll
}
