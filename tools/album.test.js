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
global.wx = {
  getAppBaseInfo: () => ({ language: 'zh_CN' }),
  getStorageSync: () => '',
  setStorageSync: () => {},
  canvasToTempFilePath: opt => {
    exported.push({ w: opt.destWidth, h: opt.destHeight, type: opt.fileType })
    opt.success({ tempFilePath: '/tmp/p' + exported.length + '.jpg' })
  }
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
    drawImage: () => log.images.push(1),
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

console.log('\n5) 页高')
ok('封面高固定', album.pageHeight({ kind: 'cover' }) === album.COVER_H)
ok('锁页高固定', album.pageHeight({ kind: 'lock' }) === album.LOCK_H)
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

const cv3 = mockCtx()
album.paintToc(cv3.ctx, { kind: 'toc', n: 3, rows: paid[1].rows }, {})
ok('目录页画了 3 行（序号 + 摘要）', cv3.log.texts.filter(x => /^0[1-3]$/.test(x.s)).length === 3)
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
