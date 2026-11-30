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
const pdf = require('./pdf')

const WIDTH = poster.WIDTH
const PAD = poster.PAD

/** 单次上限：G0 实测 40 条约 27 秒，50 条约 33 秒；再多用户会以为死机 */
const MAX_RECORDS = 50
/** 未买断时导出的上限页数：封面 + 目录 + 第 1 条 */
const FREE_PAGES = 3
/** 成册的 dpr 上限，见文件头第 3 条 */
const DPR_CAP = 2

const COVER_H = 1000
/** 锁页高度不再写死：正文按栏宽折行后行数不定，高度必须跟着量（见 lockLayout） */
const LOCK_MIN_H = 620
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
 * 目录里"没有正文"的那一行的说明。
 * 照片记录写真实张数；文字/语音记录写了 0 张照片就是事实错误。
 */
function emptyLabel(record) {
  const n = ((record && record.mediaPaths) || []).length || (record && record.mediaPath ? 1 : 0)
  if (record && record.type === 'photo' && n) return i18n.t('poster:photo_note', { n: n })
  if (record && record.type === 'voice') return i18n.t('album:toc_voice')
  return i18n.t('album:toc_empty')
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
    // 没有正文时按真实张数写；原来写 `|| 1`，把"一张都没有"也说成「（1 张照片）」
    text: truncate(r.content, 16) || emptyLabel(r)
  }))
  const tocTotalRaw = Math.max(1, Math.ceil(rows.length / TOC_PER_PAGE))
  // 未买断只给一页目录：预览是让人看清"这册子长什么样"，
  // 不是把 50 条目录全送出去。否则免费版就成了"目录全给、正文锁住"
  const tocTotal = o.licensed ? tocTotalRaw : 1

  // 页码口径：封面算第 1 页，目录紧随其后，第一条记录落在 tocTotalRaw + 2。
  // 这里必须用 tocTotalRaw 而不是 tocTotal——免费版只导出一页目录，
  // 但目录里的页面号指的是"买断后那本"，否则免费用户看到的号和记录页页脚对不上。
  const recStart = tocTotalRaw + 2
  const bookTotal = recStart + arr.length - 1
  pages[0].no = 1
  pages[0].book = bookTotal
  rows.forEach(r => {
    r.page = recStart + r.i - 1
  })

  for (let p = 0; p < tocTotal; p++) {
    pages.push({
      kind: 'toc',
      n: arr.length,
      part: p + 1,
      parts: tocTotal,
      no: 2 + p,
      book: bookTotal,
      rows: rows.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
    })
  }

  if (o.licensed) {
    arr.forEach((r, i) => pages.push({ kind: 'record', record: r, no: recStart + i, book: bookTotal }))
    return pages
  }

  // 未买断：封面 + 目录 + 前 (FREE_PAGES - 2) 条，再跟一张锁页。
  // 计划原写"前 2 页"，落地多给一条：只给封面和目录的话，
  // 预览里一条正文都没有，看不出成册长什么样，反而没有说服力。
  const head = arr.slice(0, Math.max(0, FREE_PAGES - 2))
  head.forEach((r, i) => pages.push({ kind: 'record', record: r, no: recStart + i, book: bookTotal }))
  pages.push({
    kind: 'lock',
    // 锁页不属于那本书，不编号（no 留 0）：给它一个 04 会让目录里的 04 指向两页
    no: 0,
    book: bookTotal,
    rest: arr.length - head.length,
    total: arr.length,
    // 锁页上要到三个数，且三个都必须是真数：
    // pageTotal 是买断后整本的页数（封面 + 目录 + 每条一页），
    // preview 是这一轮实际落到相册的图片数（含本页）——
    // 原来文案写"共 25 页"（其实是条数）和"先导出前 3 页"（实际 4 张），都对不上。
    pageTotal: bookTotal,
    preview: pages.length + 1
  })
  return pages
}

/**
 * 页脚页码文案：数字按"总位数"补零。
 * 28 页时是 04 / 28，108 页时是 004 / 108——不补的话 9 和 10 差一位，右对齐会跳。
 * @param {{no:number, book:number}} page
 * @returns {string} 没有页码的页（封面、锁页）返回空串
 */
function pageLabel(page) {
  if (!page || !page.no) return ''
  const digits = String(page.book || page.no).length
  // 不用 padStart：ES2017 内置方法，开发者工具只转语法不补内置对象
  const pad = n => {
    let s = String(n)
    while (s.length < digits) s = '0' + s
    return s
  }
  return pad(page.no) + ' / ' + pad(page.book || page.no)
}

function tocHeight(rows) {
  const n = (rows || []).length
  return Math.max(620, TOC_HEAD + n * TOC_ROW + TOC_TAIL)
}

/** 除记录页外，其余页面的固定高度（记录页与锁页的高度要量才知道，返回 0） */
function pageHeight(page) {
  if (!page) return 0
  if (page.kind === 'cover') return COVER_H
  if (page.kind === 'toc') return tocHeight(page.rows)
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

  // 码只出现在封面：拿到这本册子的人是没见过这个小程序的。
  // 位置必须让到分隔线上方——码卡高 190，压在 y=810 那条线上会把它从中间截断
  if (o.codeImage) {
    const size = poster.CODE_SIZE
    const codeY = COVER_H - 190 - 26 - size
    ctx.drawImage(o.codeImage, WIDTH - PAD - size, codeY, size, size)
    textRight(ctx, i18n.t('album:scan'), WIDTH - PAD - size - 24, codeY + size / 2, '24px sans-serif', C.ink2)
  }
}

/**
 * 目录每行的列位：日期 / 标题 / 页码。
 *
 * 原来最左边还有一列 `01…25`，那是"第几条"，照它翻不到任何东西。
 * 加了页码之后两列数字并排（01 配 04），反而让人分不清哪个是页码，所以整列去掉。
 */
const TOC_COL_TEXT = 110
const TOC_COL_PAGE = 62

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

  /** 标题栏可用宽度：右边必须给页码让出位置，否则长标题会压到页码上 */
  const titleMax = WIDTH - PAD - TOC_COL_PAGE - (PAD + TOC_COL_TEXT)

  let y = TOC_HEAD
  rows.forEach(row => {
    textLeft(ctx, row.date, PAD, y, '26px sans-serif', C.ink2)
    // 先按栏宽量再画：truncate 是按"字数"截的，中英混排的实际宽度只能量
    ctx.font = '26px sans-serif'
    textLeft(ctx, poster.fitText(ctx, row.text, titleMax), PAD + TOC_COL_TEXT, y, '26px sans-serif', C.ink)
    if (row.page) textRight(ctx, pad2(row.page), WIDTH - PAD, y, '26px sans-serif', C.muted)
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

/**
 * 锁页版式：正文与提示都先折行，再按行数算总高。
 *
 * 原来是「固定 900 高 + 正文画一行」，中文文案在 25 条时右边缘到 719.6（栏宽只到 690，
 * 溢出 30px），英文文案溢出 435px，提示行还会和右下角的日期叠在一起。
 * 固定高度的页面里塞不定长的文案，只有两个结局：溢出，或者被裁。
 * 所以这一页改成和记录页同一套做法——先量，再画。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{total:number, rest:number}} page
 */
function lockLayout(ctx, page) {
  const maxWidth = WIDTH - PAD * 2
  const BODY_LINE = 46
  const HINT_LINE = 40

  ctx.font = '28px sans-serif'
  const body = poster.wrapText(ctx, i18n.t('album:lock_text', { n: page.pageTotal || page.total }), maxWidth)
  ctx.font = '26px sans-serif'
  const hint = poster.wrapText(ctx, i18n.t('album:lock_hint', { n: page.preview || 0 }), maxWidth)

  const titleY = 292
  const bodyTop = 372
  const boxTop = bodyTop + body.length * BODY_LINE + 46
  const boxH = 220
  const footTop = boxTop + boxH + 56
  const H = Math.max(LOCK_MIN_H, footTop + hint.length * HINT_LINE + 46)

  return {
    body: body,
    hint: hint,
    BODY_LINE: BODY_LINE,
    HINT_LINE: HINT_LINE,
    titleY: titleY,
    bodyTop: bodyTop,
    boxTop: boxTop,
    boxH: boxH,
    footTop: footTop,
    H: H
  }
}

function paintLock(ctx, page, opts) {
  const o = opts || {}
  const C = o.palette || poster.COLOR
  const L = lockLayout(ctx, page)
  wash(ctx, L.H, C)

  textLeft(ctx, i18n.t('album:lock_title', { n: page.rest }), PAD, L.titleY, '48px sans-serif', C.ink)

  let y = L.bodyTop
  L.body.forEach(line => {
    textLeft(ctx, line, PAD, y, '28px sans-serif', C.ink2)
    y += L.BODY_LINE
  })

  // 三条虚线代表"被盖住的那几页"，比一整块色块更少压迫感
  const boxH = L.boxH
  ctx.strokeStyle = C.line
  ctx.lineWidth = 2
  ctx.strokeRect(PAD, L.boxTop, WIDTH - PAD * 2, boxH)
  for (let i = 1; i <= 3; i++) {
    const ly = L.boxTop + (boxH / 4) * i
    ctx.beginPath()
    ctx.moveTo(PAD + 30, ly)
    ctx.lineTo(WIDTH - PAD - 30, ly)
    ctx.stroke()
  }

  // 提示独占一行（可能折成多行），日期另起一行右对齐。
  // 两者原来挤在同一基线上，英文提示一长就压到日期上
  y = L.footTop
  L.hint.forEach(line => {
    textLeft(ctx, line, PAD, y, '26px sans-serif', C.ink2)
    y += L.HINT_LINE
  })
  textRight(ctx, i18n.t('album:cover_made', { d: dateFull(o.now || Date.now()) }), WIDTH - PAD, y + 6, '26px sans-serif', C.muted)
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
  /**
   * 画之前先把画布的 CSS 尺寸调成这一页的大小。
   * 顺序必须与「做成图」页一致：先 setData 改 CSS → 等布局 → 再设缓冲区 → 再画。
   * 反过来做的话，setData 引起的重排会把刚画好的内容清掉。
   */
  const prep = h =>
    typeof o.prepare === 'function' ? Promise.resolve(o.prepare(h)) : Promise.resolve()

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

      return prep(H).then(() => {
        canvas.width = Math.round(WIDTH * dpr)
        canvas.height = Math.round(H * dpr)
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.scale(dpr, dpr)

        poster.paint(ctx, rec, layout, {
          images: images,
          brandImage: brandImage,
          codeImage: null,
          palette: o.palette,
          sign: o.sign,
          // 页脚右下角给页码，slogan 让位：目录里标了页号，页脚得能对上
          pageLabel: pageLabel(page)
        })
        return { height: H, dpr: dpr }
      })
    })
  }

  const H = page && page.kind === 'lock' ? lockLayout(view.ctx, page).H : pageHeight(page) || COVER_H
  const dpr = Math.min(poster.fitDpr(H, baseDpr), DPR_CAP)

  return prep(H).then(() => {
    canvas.width = Math.round(WIDTH * dpr)
    canvas.height = Math.round(H * dpr)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.scale(dpr, dpr)

    if (page && page.kind === 'cover') paintCover(ctx, page, o)
    else if (page && page.kind === 'toc') paintToc(ctx, page, o)
    else if (page && page.kind === 'lock') paintLock(ctx, page, o)

    return { height: H, dpr: dpr }
  })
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

/**
 * 导出成一个 PDF：先逐页出 JPG，再把这些 JPG 原样拼进一个 PDF。
 *
 * 不重新编码（PDF 的 /DCTDecode 直接吃 JPEG 字节），所以画质与"存相册"那条路径
 * 完全一致——同一页在相册里和 PDF 里是同一张图，不存在"PDF 更糊"。
 * 顺带一个好处：页面尺寸从 JPG 的 SOF 段读，不需要把每页的高度另外传下来。
 *
 * @param {{canvas:object, ctx:object}} view
 * @param {Array} pages
 * @param {object} opts 同 exportAll，另加 pageWidth
 * @returns {Promise<{path:string, pageCount:number, failed:number, stopped:boolean}>}
 */
function exportPdf(view, pages, opts) {
  const o = opts || {}
  const files = []

  const inner = {}
  Object.keys(o).forEach(k => {
    inner[k] = o[k]
  })
  inner.save = path => {
    files.push(path)
  }

  return exportAll(view, pages, inner).then(res => {
    if (res.stopped && !files.length) {
      return { path: '', pageCount: 0, failed: res.failed, stopped: true }
    }

    const items = []
    files.forEach(p => {
      const data = pdf.readBytes(p)
      if (!data) return
      items.push({ data: data })
    })

    const built = pdf.build(items, { pageWidth: o.pageWidth })
    if (!built) throw new Error('pdf: no usable page')

    const base = (typeof wx !== 'undefined' && wx.env && wx.env.USER_DATA_PATH) || ''
    const path = base + '/' + i18n.t('album:pdf_name', { d: pdf.stamp(o.now) }) + '.pdf'
    wx.getFileSystemManager().writeFileSync(path, built.bytes.buffer)

    return {
      path: path,
      pageCount: built.pageCount,
      failed: res.failed,
      stopped: res.stopped
    }
  })
}

module.exports = {
  MAX_RECORDS,
  FREE_PAGES,
  DPR_CAP,
  COVER_H,
  LOCK_MIN_H,
  TOC_PER_PAGE,
  dateFull,
  dateShort,
  truncate,
  pick,
  summarize,
  spanText,
  buildPages,
  pageLabel,
  TOC_COL_TEXT,
  TOC_COL_PAGE,
  pageHeight,
  tocHeight,
  lockLayout,
  paintCover,
  paintToc,
  paintLock,
  renderPage,
  exportAll,
  exportPdf
}
