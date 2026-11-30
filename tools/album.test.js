/**
 * 成册导出（分页 / 编排 / 门控）
 * 用法：node tools/album.test.js
 *
 * 成册的错法和单张成图不同：单张是"画错了"，成册是"少了一页、顺序乱了、
 * 第 20 张崩了、没买的也能导全"——这些都不会报错，只会安静地交付一个残缺的册子。
 * 所以这里用假画布把"生成了几页、什么顺序、每页之后有没有释放"逐项录下来核对。
 */
const path = require('path')
const fs = require('fs')

const ROOT = path.resolve(__dirname, '..')
const B = path.join(ROOT, 'miniprogram')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log('  ✓ ' + name)
  } else {
    fail++
    console.log('  ✗ ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''))
  }
}
const read = p => fs.readFileSync(path.join(B, p), 'utf8')

/* ---------------- 假微信 / 假画布 ---------------- */
const exported = []
/** 假文件系统：路径 → 字节。exportPdf 要读回临时 jpg、写出 pdf */
const FILES = {}
global.wx = {
  getAppBaseInfo: () => ({ language: 'zh_CN' }),
  getStorageSync: () => '',
  setStorageSync: () => {},
  env: { USER_DATA_PATH: 'wxfile://usr' },
  getFileSystemManager: () => ({
    readFileSync: p => FILES[p] || null,
    writeFileSync: (p, data) => {
      FILES[p] = data instanceof Uint8Array ? data : new Uint8Array(data)
    }
  }),
  canvasToTempFilePath: opt => {
    exported.push({ w: opt.destWidth, h: opt.destHeight, type: opt.fileType })
    const file = '/tmp/p' + exported.length + '.jpg'
    // 存一份带 SOF 段头的假 jpg，尺寸用导出时的真实像素，pdf 那边要靠它定页面大小
    FILES[file] = fakeJpg(opt.destWidth, opt.destHeight)
    opt.success({ tempFilePath: file })
  }
}

/** 只带 SOF 段头的 jpg：够 parseJpeg 读尺寸，不需要真能解码 */
function fakeJpg(w, h, comps) {
  const n = comps || 3
  const sofLen = 8 + n * 3
  const head = [0xff, 0xd8, 0xff, 0xc0, sofLen >> 8, sofLen & 0xff, 8, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, n]
  const body = []
  for (let i = 0; i < n; i++) body.push(1, 0x11, 0)
  return Uint8Array.from(head.concat(body, [0xff, 0xd9]))
}

function mockCtx() {
  const log = { texts: [], images: [], strokes: 0 }
  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    fillText: (s, x, y) => log.texts.push({ s: String(s), x: x, y: y }),
    fillRect: () => {},
    strokeRect: () => {},
    drawImage: (img, x, y, w, h) => log.images.push({ x: x, y: y, w: w, h: h }),
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    arcTo: () => {},
    rect: () => {},
    stroke: () => {
      log.strokes++
    },
    fill: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    measureText: s => ({ width: String(s).length * 20 }),
    createLinearGradient: () => ({ addColorStop: () => {} })
  }
  return { ctx: ctx, log: log }
}

const album = require(path.join(B, 'utils/album.js'))
const poster = require(path.join(B, 'utils/poster.js'))
const i18n = require(path.join(B, 'utils/i18n.js'))

/* ---------------- 造数据 ---------------- */
const DAY = 86400000
const NOW = 1795000000000
function mk(i, patch) {
  return Object.assign(
    {
      id: 'r' + i,
      type: i % 5 === 0 ? 'photo' : i % 7 === 0 ? 'voice' : 'text',
      content: '第 ' + i + ' 条记录的内容',
      tags: i % 3 === 0 ? ['周报'] : [],
      createdAt: NOW - i * (DAY / 4),
      mediaPaths: i % 5 === 0 ? ['/a.jpg', '/b.jpg'] : [],
      duration: i % 7 === 0 ? 12 : 0,
      archivedAt: 0
    },
    patch || {}
  )
}
const ALL = []
for (let i = 1; i <= 60; i++) ALL.push(mk(i))

console.log('\n1) pick：范围、标签、上限')
const pAll = album.pick(ALL, { now: NOW })
ok('全部按上限截到 50 条', pAll.list.length === 50, pAll.list.length)
ok('total 是筛选后的真实条数', pAll.total === 60, pAll.total)
ok('超上限时 capped 为 true', pAll.capped === true)
ok('倒序：第一条最新', pAll.list[0].id === 'r1', pAll.list[0].id)
ok('倒序：最后一条是 r50', pAll.list[49].id === 'r50', pAll.list[49].id)

const p7 = album.pick(ALL, { now: NOW, scope: 'd7' })
ok('近 7 天不含 7 天前的记录', p7.list.every(r => r.createdAt >= NOW - 7 * DAY))
ok('近 7 天条数正确（每 6 小时一条 → 28 条）', p7.total === 28, p7.total)
ok('近 7 天不到上限，capped 为 false', p7.capped === false)

const pTag = album.pick(ALL, { now: NOW, tag: '周报' })
ok('按标签筛选只剩该标签', pTag.list.every(r => r.tags.indexOf('周报') >= 0))
ok('标签 + 范围是「与」', album.pick(ALL, { now: NOW, tag: '周报', scope: 'd7' }).list.length <= pTag.list.length)

const pArch = album.pick(ALL.concat([mk(99, { archivedAt: 1 })]), { now: NOW })
ok('归档的不进成册', pArch.list.every(r => r.id !== 'r99'))
ok('空数组不抛错', album.pick([], {}).list.length === 0)
ok('undefined 入参不抛错', album.pick(undefined, undefined).list.length === 0)

console.log('\n2) summarize / spanText')
const sum = album.summarize(ALL.slice(0, 10))
ok('条数对', sum.n === 10, sum.n)
ok('类型分布加起来等于条数', sum.byType.text + sum.byType.voice + sum.byType.photo === 10)
ok('from 是最早、to 是最近', sum.from < sum.to)
const sameDay = album.summarize([mk(1, { createdAt: NOW }), mk(2, { createdAt: NOW })])
ok('同一天只显示一个日期', album.spanText(sameDay) === album.dateFull(NOW), album.spanText(sameDay))
ok('跨天用破折号连接', album.spanText(sum).indexOf('—') > 0, album.spanText(sum))
ok('空列表 spanText 为空串', album.spanText(album.summarize([])) === '')

console.log('\n3) truncate')
ok('短文本原样返回', album.truncate('短句', 16) === '短句')
ok('长文本截断后长度等于上限', album.truncate('一二三四五六七八九十一二三四五六七八', 16).length === 16)
ok('截断加省略号', album.truncate('一二三四五六七八九十一二三四五六七八', 16).slice(-1) === '…')
ok('换行压成空格', album.truncate('a\n b', 10) === 'a b')
ok('空串返回空串', album.truncate('', 10) === '')
ok('null 返回空串', album.truncate(null, 10) === '')

console.log('\n4) buildPages：买断与未买断')
const list3 = ALL.slice(0, 3)
const paid = album.buildPages(list3, { licensed: true })
ok('买断：封面 + 目录 + 每条一页', paid.length === 2 + 3, paid.length)
ok('买断：第 1 页是封面', paid[0].kind === 'cover')
ok('买断：第 2 页是目录', paid[1].kind === 'toc')
ok('买断：没有锁页', paid.every(p => p.kind !== 'lock'))
ok('买断：记录页按时间倒序', paid[2].record.id === 'r1' && paid[4].record.id === 'r3')
ok('目录行数与条数一致', paid[1].rows.length === 3)
ok('目录行带序号', paid[1].rows[0].i === 1 && paid[1].rows[2].i === 3)

const free = album.buildPages(list3, { licensed: false })
ok('未买断：封面 + 目录 + 1 条 + 锁页', free.length === 4, free.length)
ok('未买断：最后一页是锁页', free[free.length - 1].kind === 'lock')
ok('锁页写明剩余页数', free[free.length - 1].rest === 2, free[free.length - 1].rest)
ok('锁页写明总页数', free[free.length - 1].total === 3)
// 锁页上有三个数字，原来两个是错的：说"共 25 页"（实际 28）、"先导出前 3 页"（实际 4 张）
ok('锁页的整本页数 = 买断后的实际页数',
  free[3].pageTotal === album.buildPages(list3, { licensed: true }).length,
  { 锁页: free[3].pageTotal, 实际: album.buildPages(list3, { licensed: true }).length })
ok('锁页的预览张数 = 这一轮真正落相册的张数', free[3].preview === free.length, { 锁页: free[3].preview, 实际: free.length })
// 目录跨页时最容易算错：免费版只有 1 页目录，买断后是 2 页，拿免费的去算会少一页
const list25 = ALL.slice(0, 25)
const free25 = album.buildPages(list25, { licensed: false })
const paid25 = album.buildPages(list25, { licensed: true })
ok('25 条（目录跨页）时整本页数仍对得上',
  free25[free25.length - 1].pageTotal === paid25.length,
  { 锁页: free25[free25.length - 1].pageTotal, 实际: paid25.length })
ok('25 条时目录确实占 2 页（不成立说明上一条核对没意义）',
  paid25.filter(p => p.kind === 'toc').length === 2)
ok('免费页数常量是 3', album.FREE_PAGES === 3)
ok('空列表不生成任何页', album.buildPages([], { licensed: true }).length === 0)

// 50 条挤在一页目录会是一条 3500px 的长条，所以按 20 行切开
const bigPages = album.buildPages(pAll.list, { licensed: true })
const tocs = bigPages.filter(p => p.kind === 'toc')
ok('50 条生成 3 页目录（20+20+10）', tocs.length === 3, tocs.length)
ok('每页目录不超过 20 行', tocs.every(p => p.rows.length <= album.TOC_PER_PAGE))
ok('目录行数加起来等于条数', tocs.reduce((s, p) => s + p.rows.length, 0) === 50)
ok('序号跨页连续（第 2 页从 21 开始）', tocs[1].rows[0].i === 21, tocs[1].rows[0].i)
ok('多页目录带页码标记', tocs[1].part === 2 && tocs[1].parts === 3)
ok('记录页排在所有目录页之后', bigPages[1 + tocs.length].kind === 'record')

// 预览不能把 50 条目录全送出去，否则"目录全给、正文锁住"就成了半个免费产品
const freeBig = album.buildPages(pAll.list, { licensed: false })
ok('未买断 + 50 条：仍是 4 页（封面/1 页目录/1 条/锁页）', freeBig.length === 4, freeBig.length)
ok('未买断只给一页目录', freeBig.filter(p => p.kind === 'toc').length === 1)
ok('未买断目录只列 20 行', freeBig.filter(p => p.kind === 'toc')[0].rows.length === 20)

console.log('\n4b) 目录里「没正文」的标注')
// 原来写 (mediaPaths||[]).length || 1：一张照片都没有的记录被标成「（1 张照片）」
const empties = [
  { id: 'e1', type: 'text', content: '', createdAt: NOW, tags: [] },
  { id: 'e2', type: 'photo', content: '', createdAt: NOW, tags: [], mediaPaths: [] },
  { id: 'e3', type: 'photo', content: '', createdAt: NOW, tags: [], mediaPaths: ['/a.jpg', '/b.jpg'] },
  { id: 'e4', type: 'voice', content: '', createdAt: NOW, tags: [], mediaPaths: ['/v.mp3'] }
]
const er = album.buildPages(empties, { licensed: true }).filter(p => p.kind === 'toc')[0].rows
ok('空文字记录标「无正文」，不是「1 张照片」', er[0].text === i18n.t('album:toc_empty'), er[0].text)
ok('照片记录但一张都没读出来，也不说成 1 张', er[1].text === i18n.t('album:toc_empty'), er[1].text)
ok('真有 2 张就写 2 张', er[2].text === i18n.t('poster:photo_note', { n: 2 }), er[2].text)
ok('语音记录标「语音」', er[3].text === i18n.t('album:toc_voice'), er[3].text)

console.log('\n4c) 页码：目录里的号必须能翻到同一张')
// 之前目录那列 01…25 是"第几条"，不带任何路径；页脚也没有页码。
// 现在：封面 1、目录紧随其后、第一条记录落在 目录页数+2，页脚写 "04 / 28"。
{
  const label = album.buildPages(list25, { licensed: true })
  const recs = label.filter(p => p.kind === 'record')
  ok('第一条记录的页码 = 目录页数 + 2（25 条时目录 2 页）', recs[0].no === 4, recs[0].no)
  ok('记录页页码连续', recs.every((p, i) => p.no === 4 + i), recs.slice(0, 3).map(p => p.no))
  ok('末页页码 = 整本页数', recs[recs.length - 1].no === label.length, {
    末页: recs[recs.length - 1].no,
    总页数: label.length
  })
  ok('页脚文案是 "04 / 28"', album.pageLabel(recs[0]) === '04 / 28', album.pageLabel(recs[0]))
  ok('封面不写页码（没有 no 就返回空串）', album.pageLabel({ kind: 'cover', no: 0 }) === '')

  // 100 页以上要按总位数补零，否则 9 和 10 差一位，右对齐会跳
  const big = album.pageLabel({ no: 9, book: 105 })
  ok('三位数总页数时补零到同宽', big === '009 / 105', big)

  // 目录里的号必须和记录页的号一一对应
  const toc = label.filter(p => p.kind === 'toc')[0]
  ok('目录第 1 行的页码 = 第 1 张记录页的页码', toc.rows[0].page === recs[0].no, {
    目录: toc.rows[0].page,
    记录页: recs[0].no
  })
  ok('目录页码逐行递增', toc.rows.every((r, i) => r.page === recs[i].no), toc.rows.slice(0, 3).map(r => r.page))

  // 免费预览：只导出 1 页目录 + 1 条，但页面号仍指"买断后那本"
  const freeL = album.buildPages(list25, { licensed: false })
  const freeRec = freeL.filter(p => p.kind === 'record')
  ok('免费预览的记录页也用真实页码（第 4 页，不是第 3 页）', freeRec[0].no === 4, freeRec[0].no)
  ok('锁页不编号（no=0）', freeL[freeL.length - 1].no === 0, freeL[freeL.length - 1].no)
  ok('免费预览里目录与记录页的号仍然对得上',
    freeL.filter(p => p.kind === 'toc')[0].rows[0].page === freeRec[0].no)
}

console.log('\n4d) 页码与标题在版面上不打架')
{
  // 标题列必须给页码让位：以前标题从 PAD+200 起排到右边距，几乎顶到 690
  const tc = mockCtx()
  album.paintToc(tc.ctx, paid25.filter(p => p.kind === 'toc')[0], {})
  const titleLeft = 60 + album.TOC_COL_TEXT
  const pageColLeft = 750 - 60 - album.TOC_COL_PAGE
  const titles = tc.log.texts.filter(t => t.x === titleLeft)
  ok('每行都画了标题', titles.length === 20, titles.length)
  ok('最左列是日期（序号列已去掉，免得和页码混淆）',
    tc.log.texts.filter(t => t.x === 60 && t.y >= 200).every(t => /^\d\d\.\d\d$/.test(t.s)),
    tc.log.texts.filter(t => t.x === 60 && t.y >= 200).slice(0, 3).map(t => t.s))
  ok('标题不越过页码列',
    titles.every(t => titleLeft + t.s.length * 20 <= pageColLeft),
    titles.filter(t => titleLeft + t.s.length * 20 > pageColLeft).slice(0, 2).map(t => t.s))
  // y 必须过滤：目录标题右上角那行「25 条」也右对齐在 690
  const nums = tc.log.texts.filter(t => t.x === 690 && t.y >= 200)
  ok('每行都画了页码', nums.length === 20, nums.length)
  ok('页码是纯数字', nums.every(t => /^\d+$/.test(t.s)), nums.slice(0, 3).map(t => t.s))
  ok('页码在标题右侧（同一行）', nums[0].y === titles[0].y, { 码: nums[0].y, 题: titles[0].y })
}

console.log('\n5) 页高')
ok('封面高固定', album.pageHeight({ kind: 'cover' }) === album.COVER_H)
// 锁页原来写死 900 高：中文正文右边缘到 719.6（栏宽只到 690，溢出 30px），
// 英文溢出 435px，提示行还和日期叠在一起。现在改成先折行再算高。
const lkCtx = mockCtx()
const lkZh = album.lockLayout(lkCtx.ctx, { kind: 'lock', rest: 47, total: 50 })
ok('锁页高度交给 lockLayout 量（页高不再写死）', album.pageHeight({ kind: 'lock' }) === 0)
ok('锁页正文按栏宽折行', lkZh.body.length >= 1, lkZh.body.length)
ok('锁页每行都不超过栏宽',
  lkZh.body.every(l => lkCtx.ctx.measureText(l).width <= 750 - 60 * 2), lkZh.body)
ok('锁页提示也折行', Array.isArray(lkZh.hint) && lkZh.hint.length >= 1)
ok('锁页高度不低于下限', lkZh.H >= album.LOCK_MIN_H, lkZh.H)
ok('锁页内容底边留在页内',
  lkZh.footTop + lkZh.hint.length * lkZh.HINT_LINE <= lkZh.H, lkZh.H)
ok('目录随行数增高', album.tocHeight(new Array(30).fill({})) > album.tocHeight(new Array(3).fill({})))
ok('目录最少 620 高', album.tocHeight([]) === 620)
ok('记录页高度交给 measure（这里返回 0）', album.pageHeight({ kind: 'record' }) === 0)

console.log('\n6) 画固定页：文案与码')
const cv = mockCtx()
album.paintCover(cv.ctx, { kind: 'cover', meta: album.summarize(list3) }, { now: NOW })
const coverTexts = cv.log.texts.map(x => x.s).join('|')
ok('封面写了条数', coverTexts.indexOf('共 3 条') >= 0, coverTexts)
ok('封面写了文字/语音/照片分布', coverTexts.indexOf('文字') >= 0 && coverTexts.indexOf('照片') >= 0)
ok('封面写了成册日期', coverTexts.indexOf(album.dateFull(NOW)) >= 0)
ok('没有码就不画码', cv.log.images.length === 0)

const cv2 = mockCtx()
album.paintCover(cv2.ctx, { kind: 'cover', meta: album.summarize(list3) }, { now: NOW, codeImage: {} })
ok('有码就画一次', cv2.log.images.length === 1, cv2.log.images.length)
const codeRect = cv2.log.images[0]
ok('封面码整个落在分隔线上方（原来压在 y=810 上被截断）',
  codeRect.y + codeRect.h <= album.COVER_H - 190, codeRect)

const cv3 = mockCtx()
album.paintToc(cv3.ctx, { kind: 'toc', n: 3, rows: paid[1].rows }, {})
// 序号列在 PAD 处；页码列也在最右边，两者都是数字，必须按横坐标分开数
ok('目录页画了 3 行日期（序号列已去掉）',
  cv3.log.texts.filter(x => x.x === 60 && x.y >= 200 && /^\d\d\.\d\d$/.test(x.s)).length === 3,
  cv3.log.texts.filter(x => x.x === 60 && x.y >= 200).map(x => x.s))
ok('目录页有标题', cv3.log.texts.some(x => x.s === i18n.t('album:toc_title')))

const cv4 = mockCtx()
album.paintLock(cv4.ctx, { kind: 'lock', rest: 2, total: 3 }, {})
ok('锁页写了剩余页数', cv4.log.texts.some(x => x.s.indexOf('还有 2 页') >= 0))

/* ---------------- 7) 编排：顺序跑，避免共用计数器 ---------------- */
function fakeView() {
  const m = mockCtx()
  const canvas = { width: 0, height: 0 }
  return { view: { canvas: canvas, ctx: m.ctx }, canvas: canvas }
}

async function run() {
  console.log('\n6b) 画布 CSS 尺寸：导出前必须先调成当前页高')
  // canvasToTempFilePath 的 width/height 按画布的 CSS 尺寸取（官方文档：width 默认
  // 「canvas 宽度 - x」，destWidth 默认「width × 屏幕像素密度」）。CSS 写死 400px
  // 而页高 2044px 时，导出只能拿到顶上 400px。做成图页一直是跟随的，成册页漏了。
  const albumWxml = read('pages/album/album.wxml')
  ok('画布 CSS 高跟着 cvH 走（不再写死 400px）', /height: \{\{cvH\}\}px/.test(albumWxml),
    (albumWxml.match(/style="[^"]*"/) || [])[0])
  const albumPage = read('pages/album/album.js')
  ok('导出时把 cvH 设成当前页高',
    /prepare: h => new Promise\(resolve => this\.setData\(\{ cvH: Math\.round\(h\) \}, resolve\)\)/.test(albumPage))

  const drawOrder = []
  const mc = mockCtx()
  mc.ctx.fillText = (s, x, y) => { drawOrder.push('paint'); mc.log.texts.push({ s: String(s), x: x, y: y }) }
  const cvA = { width: 0, height: 0 }
  await album.renderPage({ canvas: cvA, ctx: mc.ctx }, { kind: 'cover', meta: album.summarize(list3) }, {
    prepare: h => { drawOrder.push('prepare:' + h); return Promise.resolve() }
  })
  ok('先 prepare（改 CSS）再绘制', drawOrder.length > 1 && drawOrder[0].indexOf('prepare:') === 0, drawOrder.slice(0, 3))
  ok('prepare 拿到的高度就是这一页的高度', drawOrder[0] === 'prepare:' + album.COVER_H, drawOrder[0])

  console.log('\n7) exportAll：串行、释放、可停、失败不连坐')
  const pages5 = album.buildPages(list3, { licensed: true })

  // a) 全部成功
  const fa = fakeView()
  exported.length = 0
  const order = []
  const ra = await album.exportAll(fa.view, pages5, {
    baseDpr: 3,
    save: p => {
      order.push(p)
      return Promise.resolve()
    }
  })
  ok('5 页全部导出（封面 + 目录 + 3 条）', ra.done === 5, ra)
  ok('没有失败', ra.failed === 0)
  ok('按页序保存（串行：先保存完第 1 页才画第 2 页）', order.length === 5 && order[0] === '/tmp/p1.jpg' && order[4] === '/tmp/p5.jpg', order)
  ok('每张都调用了 canvasToTempFilePath', exported.length === 5, exported.length)
  ok('导出后画布缩到 1px 释放位图', fa.canvas.width === 1 && fa.canvas.height === 1, [fa.canvas.width, fa.canvas.height])
  const dpr = exported[0].w / poster.WIDTH
  ok('dpr 不超过成册上限 2.0', dpr <= album.DPR_CAP + 0.001, dpr)
  ok('每页都是 jpg', exported.every(e => e.type === 'jpg'))

  // b) 中途停下
  const fb = fakeView()
  let n = 0
  const rb = await album.exportAll(fb.view, pages5, {
    baseDpr: 2,
    save: () => Promise.resolve(),
    shouldStop: () => {
      n++
      return n > 2
    }
  })
  ok('中途停下时 stopped 为 true', rb.stopped === true, rb)
  ok('停下时已存的保留', rb.done === 2, rb.done)
  ok('停下后不再继续导出', rb.done + rb.failed < rb.total)

  // c) 单页失败
  const fc = fakeView()
  let calls = 0
  const rc = await album.exportAll(fc.view, pages5, {
    baseDpr: 2,
    save: () => {
      calls++
      // 第 2 张失败，其余继续
      return calls === 2 ? Promise.reject(new Error('perm')) : Promise.resolve()
    }
  })
  ok('单页失败只记 failed，不中断整批', rc.failed === 1 && rc.done === 4, rc)

  // d) 进度回调
  const fd = fakeView()
  let starts = 0
  let dones = 0
  await album.exportAll(fd.view, pages5, {
    baseDpr: 2,
    onProgress: p => {
      if (p.phase === 'start') starts++
      if (p.phase === 'done') dones++
    },
    save: () => Promise.resolve()
  })
  ok('每页都有 start 与 done 两次进度回调', starts === 5 && dones === 5, [starts, dones])

  console.log('\n8) exportPdf：先逐页出 jpg，再拼成一个能打开的文件')
  const fe = fakeView()
  exported.length = 0
  const rp = await album.exportPdf(fe.view, pages5, { baseDpr: 2 })
  ok('返回一个 .pdf 路径', /\.pdf$/.test(rp.path), rp.path)
  ok('页数 = 页面数', rp.pageCount === pages5.length, rp)
  ok('文件真的写出来了', !!FILES[rp.path], Object.keys(FILES).length)
  const bytes = FILES[rp.path]
  const text = Array.from(bytes.subarray(0, 8)).map(c => String.fromCharCode(c)).join('')
  ok('以 %PDF- 开头', text === '%PDF-1.4', text)

  const tail = Array.from(bytes.subarray(bytes.length - 8)).map(c => String.fromCharCode(c)).join('')
  ok('以 %%EOF 结尾', /%%EOF\s*$/.test(tail), tail)

  /** 按 startxref 回读 xref，逐条校验偏移 */
  const ascii = (b, from, to) => {
    let out = ''
    for (let i = from; i < to && i < b.length; i++) out += String.fromCharCode(b[i])
    return out
  }
  const all = ascii(bytes, 0, bytes.length)
  const sx = all.lastIndexOf('startxref')
  const xrefAt = parseInt(all.slice(sx + 9).trim(), 10)
  ok('startxref 指向 xref 段', ascii(bytes, xrefAt, xrefAt + 4) === 'xref')
  const table = all.slice(xrefAt)
  const rows = []
  const re = /(\d{10}) \d{5} ([fn]) /g
  let m
  while ((m = re.exec(table))) rows.push({ at: parseInt(m[1], 10), t: m[2] })
  ok('xref 条目数 = 对象数 + 1', rows.length === 1 + 2 + pages5.length * 3, rows.length)
  const wrong = []
  for (let i = 1; i < rows.length; i++) {
    if (ascii(bytes, rows[i].at, rows[i].at + 12).indexOf(i + ' 0 obj') !== 0) {
      wrong.push({ n: i, head: ascii(bytes, rows[i].at, rows[i].at + 12) })
    }
  }
  ok('每个偏移都真的指向 "N 0 obj"（错一个字节文件就打不开）', wrong.length === 0, wrong)
  ok('trailer 的 /Size 与 xref 一致', new RegExp('/Size ' + rows.length + ' ').test(all), rows.length)

  // 页面尺寸来自每页 jpg 的真实像素：记录页会比封面高
  const boxes = all.match(/\/MediaBox \[ 0 0 [\d.]+ [\d.]+ \]/g) || []
  ok('每页都有 MediaBox', boxes.length === pages5.length, boxes.length)
  // [ 0 0 W H ] → split 后 index 4 是宽、5 是高
  const heights = boxes.map(b => parseFloat(b.split(' ')[5]))
  ok('页面高度不全都一样（跟着图的比例走，不是硬塞 A4）', new Set(heights).size > 1, heights)
  ok('封面页高 = 595.28 × 1000/750',
    Math.abs(heights[0] - (595.28 * album.COVER_H) / 750) < 0.02, heights[0])

  // 中途停下：一页都没出就不写文件，返回空路径
  const fs2 = fakeView()
  const rz = await album.exportPdf(fs2.view, pages5, {
    baseDpr: 2,
    shouldStop: () => true
  })
  ok('一页没成就返回空路径，不生成半个 PDF', rz.path === '' && rz.pageCount === 0 && rz.stopped === true, rz)
}

run().then(() => {
  console.log('\n8) 源码守卫')
  const src = read('utils/album.js')
  ok('不发网络请求', !/wx\.request|wx\.cloud/.test(src))
  ok('串行实现（递归 step，不用 Promise.all 批量导出）', /function step\(\)/.test(src) && !/Promise\.all\([^)]*pages/.test(src))
  ok('每页之后释放画布', src.indexOf('view.canvas.width = 1') >= 0)
  ok('记录页不带小程序码（码只在封面）', (src.match(/codeImage: null/g) || []).length === 2)
  ok('单次上限 50', album.MAX_RECORDS === 50)
  ok('dpr 上限 2.0', album.DPR_CAP === 2)

  const page = read('pages/album/album.js')
  ok('页面用 album.exportAll', /album\.exportAll\(/.test(page))
  ok('页面传 shouldStop（可中断）', /shouldStop:/.test(page))
  ok('页面离开时停下', /onUnload[\s\S]{0,120}stopped = true/.test(page))
  ok('保存失败会引导去设置', /openSetting/.test(page))

  const appJson = JSON.parse(read('app.json'))
  ok('页面已注册', appJson.pages.indexOf('pages/album/album') >= 0)

  console.log('\n9) 文案：中英成对')
  const keys = Object.keys(i18n.pack('album'))
  ok('album 命名空间非空', keys.length >= 20, keys.length)
  const zh = {}
  keys.forEach(k => (zh[k] = i18n.t('album:' + k)))
  i18n.setLang('en')
  const missing = []
  const cjk = []
  keys.forEach(k => {
    const v = i18n.t('album:' + k)
    if (v === 'album:' + k) missing.push(k)
    if (/[\u4e00-\u9fa5]/.test(v)) cjk.push(k)
  })
  i18n.setLang('zh')
  ok('英文都有对应值', missing.length === 0, missing)
  ok('英文里没有中文', cjk.length === 0, cjk)
  ok('中文不是空串', keys.every(k => String(zh[k]).length > 0))

  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
})
