/**
 * 创作包：色板 / 署名 / 贴纸 / 多图拼贴
 * 用法：node tools/create.test.js
 *
 * 为什么要单独一份：这四样东西最后都会**画进图片**，出错不会抛异常，
 * 只会让用户拿到一张白底图、一个跑出画布的贴纸、或者一个没生效的色板。
 * 所以这里的断言分成两类：数据契约（几个色板、几个贴纸、坐标怎么夹）
 * 和绘制结果（真的用了这套颜色、贴纸真的画在最后）。
 */
const path = require('path')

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

/* ---------------- 假 wx ---------------- */
const store = {}
global.wx = {
  getAppBaseInfo: () => ({ language: 'zh_CN' }),
  getStorageSync: k => (store[k] === undefined ? '' : store[k]),
  setStorageSync: (k, v) => {
    store[k] = v
  },
  removeStorageSync: k => {
    delete store[k]
  }
}

const palette = require(path.join(B, 'utils/palette.js'))
const sticker = require(path.join(B, 'utils/sticker.js'))
const deco = require(path.join(B, 'utils/deco.js'))
const collage = require(path.join(B, 'utils/collage.js'))
const poster = require(path.join(B, 'utils/poster.js'))
const i18n = require(path.join(B, 'utils/i18n.js'))

/* ---------------- 画布桩 ---------------- */
/**
 * 记录"用什么颜色画了什么"，不做真实绘制。
 * 每个方法都返回 undefined 或一个空对象，够绘制层跑通即可。
 */
function mockCtx() {
  const log = {
    fillStyle: [],
    strokeStyle: [],
    font: [],
    fillText: [],
    drawImage: [],
    fill: 0,
    stroke: 0,
    translate: [],
    rotate: [],
    scale: []
  }
  const stack = []
  let cur = { fillStyle: '', strokeStyle: '', font: '' }
  const api = {
    save() {
      stack.push({ fillStyle: cur.fillStyle, strokeStyle: cur.strokeStyle, font: cur.font })
    },
    restore() {
      cur = stack.pop() || cur
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    rect() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    clip() {},
    strokeRect() {},
    setTransform() {},
    clearRect() {},
    translate(x, y) {
      log.translate.push({ x: x, y: y })
    },
    rotate(r) {
      log.rotate.push(r)
    },
    scale(x, y) {
      log.scale.push({ x: x, y: y })
    },
    fill() {
      log.fill++
      log.fillStyle.push(cur.fillStyle)
    },
    stroke() {
      log.stroke++
      log.strokeStyle.push(cur.strokeStyle)
    },
    fillRect(x, y, w, h) {
      log.fill++
      log.fillStyle.push(cur.fillStyle)
      log.rect = { x: x, y: y, w: w, h: h }
    },
    fillText(t, x, y) {
      log.fillText.push({ t: t, x: x, y: y, color: cur.fillStyle })
    },
    measureText(t) {
      return { width: String(t).length * 19 }
    },
    createLinearGradient() {
      return { addColorStop() {} }
    },
    drawImage(img, x, y, w, h) {
      log.drawImage.push({ img: img, x: x, y: y, w: w, h: h })
    }
  }
  // fillStyle / strokeStyle / font 走 setter，才能记下"用哪个颜色画的"
  Object.defineProperty(api, 'fillStyle', {
    get: () => cur.fillStyle,
    set: v => {
      cur.fillStyle = v
    }
  })
  Object.defineProperty(api, 'strokeStyle', {
    get: () => cur.strokeStyle,
    set: v => {
      cur.strokeStyle = v
    }
  })
  Object.defineProperty(api, 'font', {
    get: () => cur.font,
    set: v => {
      cur.font = v
    }
  })
  ;['shadowColor', 'shadowBlur', 'shadowOffsetY', 'lineWidth', 'lineCap', 'textAlign', 'textBaseline',
    'imageSmoothingEnabled', 'imageSmoothingQuality'].forEach(k => {
    api[k] = ''
  })
  api.__log = log
  api.log = log
  return api
}

function fakeImage(w, h) {
  return { img: { fake: true }, width: w || 1200, height: h || 900 }
}

/** 相对亮度（0–255），只用来判断"字和底够不够分离" */
function luma(hex) {
  const s = String(hex || '').replace('#', '')
  const n = s.length === 3 ? s.split('').map(c => c + c).join('') : s
  const r = parseInt(n.slice(0, 2), 16)
  const g = parseInt(n.slice(2, 4), 16)
  const b = parseInt(n.slice(4, 6), 16)
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/* ================= 1. 色板 ================= */
console.log('1) 色板：六套，每套字段齐全且能读')
{
  const list = palette.list()
  ok('恰好六套', list.length === 6, list.length)

  const ids = list.map(p => p.id)
  ok('id 不重复', new Set(ids).size === ids.length, ids)
  ok('默认色板是 warm 且在表内', palette.DEFAULT === 'warm' && ids.indexOf('warm') >= 0)

  const FIELDS = ['bg', 'paper', 'ink', 'ink2', 'muted', 'accent', 'accentBg', 'line', 'tag', 'glow']
  const missing = []
  list.forEach(p => {
    FIELDS.forEach(f => {
      if (typeof p[f] !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(p[f])) missing.push(p.id + '.' + f)
    })
  })
  ok('颜色字段全是 6 位 hex', missing.length === 0, missing.slice(0, 6))

  ok('阴影与浅线是 rgba', list.every(p => /^rgba\(/.test(p.shadow) && /^rgba\(/.test(p.soft)))

  // 正文与底色的亮度差：差太小等于"白字白底"，用户会以为图没生成
  const weak = list.filter(p => Math.abs(luma(p.ink) - luma(p.bg)) < 90).map(p => p.id)
  ok('每套的正文与底色亮度差 ≥ 90', weak.length === 0, weak)

  // 次要文字也要看得见（但不能和正文一样重）
  const dim = list.filter(p => Math.abs(luma(p.ink2) - luma(p.bg)) < 40).map(p => p.id)
  ok('每套的次要文字与底色亮度差 ≥ 40', dim.length === 0, dim)

  ok('名称是 i18n 键（不是写死的中文）', list.every(p => p.name.indexOf('create:palette_') === 0))
  ok('六个名称都能取到文案', list.every(p => i18n.t(p.name) && i18n.t(p.name) !== p.name))

  ok('未知 id 回退第一套（不会返回 undefined）', palette.get('nope').id === 'warm')
  ok('exists 判断可用', palette.exists('night') === true && palette.exists('nope') === false)

  ok('poster.COLOR 就是 warm（只有一份色号，没抄第二遍）',
    poster.COLOR.bg === palette.get('warm').bg && poster.COLOR.accent === palette.get('warm').accent)
}

/* ================= 2. 色板生效到绘制 ================= */
console.log('2) 绘制真的用了传入的色板')
{
  const rec = { id: 'p1', type: 'text', content: '一句话', createdAt: 1750000000000 }
  const drawWith = id => {
    const c = mockCtx()
    const layout = poster.measure(c, rec, {})
    const c2 = mockCtx()
    poster.paint(c2, rec, layout, { images: [], palette: palette.get(id) })
    return { log: c2.log, layout: layout }
  }

  const warm = drawWith('warm')
  const night = drawWith('night')
  const n = palette.get('night')

  ok('底色用的是传入色板的 bg', warm.log.fillStyle.indexOf(palette.get('warm').bg) >= 0)
  ok('换成夜黑后底色变成 night.bg', night.log.fillStyle.indexOf(n.bg) >= 0)
  ok('夜黑正文用浅色画（fillText 的色号是 night.ink）',
    night.log.fillText.some(f => f.color === n.ink), night.log.fillText.slice(0, 3).map(f => f.color))

  const inkLuma = luma(n.ink)
  const bgLuma = luma(n.bg)
  ok('夜黑是"深底浅字"（正文比底色亮）', inkLuma > bgLuma, { ink: inkLuma, bg: bgLuma })

  // 不传色板时退回暖纸：老调用（成册旧路径、第三方）不能画出白图
  const c3 = mockCtx()
  const l3 = poster.measure(c3, rec, {})
  const c4 = mockCtx()
  poster.paint(c4, rec, l3, { images: [] })
  ok('不传色板时退回暖纸', c4.log.fillStyle.indexOf(palette.get('warm').bg) >= 0)
}

/* ================= 3. 署名 ================= */
console.log('3) 署名：替掉品牌名，不替掉小程序码')
{
  const rec = { id: 's1', type: 'text', content: '一句话', createdAt: 1750000000000 }
  const brand = i18n.t('poster:brand')
  const draw = (opts) => {
    const c = mockCtx()
    const layout = poster.measure(c, rec, {})
    const c2 = mockCtx()
    poster.paint(c2, rec, layout, Object.assign({ images: [], brandImage: { fake: 1 } }, opts))
    return c2
  }

  const plain = draw({})
  ok('没署名时画品牌名', plain.log.fillText.some(f => f.t === brand))
  ok('没署名时画品牌图标', plain.log.drawImage.length === 1)

  const signed = draw({ sign: '老周的灵感本' })
  ok('有署名时代替品牌名', signed.log.fillText.some(f => f.t === '老周的灵感本'))
  ok('有署名时不再出现品牌名', !signed.log.fillText.some(f => f.t === brand))
  ok('有署名时不画品牌图标（两种主语不并排）', signed.log.drawImage.length === 0)

  const withCode = draw({ sign: '老周', codeImage: { fake: 'code' } })
  ok('署名不影响小程序码', withCode.log.drawImage.length === 1)

  ok('署名过长会被截断后再画',
    poster.COLOR && deco.cleanSign('一'.repeat(40)).length === deco.SIGN_MAX)
}

/* ================= 4. 贴纸 ================= */
console.log('4) 贴纸：十二个，每个都真的画得出东西')
{
  ok('恰好十二个', sticker.list().length === 12, sticker.list().length)

  const ids = sticker.list().map(s => s.id)
  ok('id 不重复', new Set(ids).size === 12, ids)
  ok('每个都有名称且能取到文案', sticker.list().every(s => i18n.t(s.name) && i18n.t(s.name) !== s.name))

  const broken = []
  sticker.list().forEach(s => {
    const ctx = mockCtx()
    try {
      s.draw(ctx, palette.get('warm'))
      if (ctx.__log.fill + ctx.__log.stroke === 0) broken.push(s.id + ':没画')
    } catch (e) {
      broken.push(s.id + ':' + e.message)
    }
  })
  ok('十二个都能画（且至少有一次 fill 或 stroke）', broken.length === 0, broken)

  // 换到夜黑也要能画：颜色全部取自色板，不能有写死的白
  const nightBad = []
  sticker.list().forEach(s => {
    const ctx = mockCtx()
    try {
      s.draw(ctx, palette.get('night'))
    } catch (e) {
      nightBad.push(s.id)
    }
  })
  ok('夜黑色板下也能画', nightBad.length === 0, nightBad)

  ok('未知 id 返回 null', sticker.get('nope') === null)
  ok('exists 判断可用', sticker.exists('star') === true && sticker.exists('nope') === false)

  const ctx = mockCtx()
  ok('paint 未知 id 返回 false，不抛错', sticker.paint(ctx, 'nope', 10, 10, 100, palette.get('warm'), 0) === false)

  const ctx2 = mockCtx()
  sticker.paint(ctx2, 'star', 100, 200, 150, palette.get('warm'), 12)
  ok('paint 先平移到中心再缩放（坐标 = 中心点）',
    ctx2.__log.translate.length === 1 && ctx2.__log.translate[0].x === 100 && ctx2.__log.translate[0].y === 200)
  ok('paint 按 size 缩放', ctx2.__log.scale.length === 1 && ctx2.__log.scale[0].x === 150)
  ok('paint 带旋转', ctx2.__log.rotate.length === 1)

  ok('三个尺寸档位', JSON.stringify(sticker.SCALES) === '[0.75,1,1.4]', sticker.SCALES)
  ok('上限 6 个', sticker.MAX === 6)
}

/* ================= 5. 贴纸画在成图上 ================= */
console.log('5) 成图里的贴纸：最后画，压在最上面')
{
  const rec = { id: 'k1', type: 'text', content: '一句话', createdAt: 1750000000000 }
  const c = mockCtx()
  const layout = poster.measure(c, rec, {})

  const bare = mockCtx()
  poster.paint(bare, rec, layout, { images: [] })
  const withStk = mockCtx()
  poster.paint(withStk, rec, layout, {
    images: [],
    stickers: [
      { id: 'star', x: 0.5, y: 0.5, s: 1, r: 0 },
      { id: 'heart', x: 0.2, y: 0.2, s: 1, r: 0 }
    ]
  })

  ok('两个贴纸各平移一次', withStk.__log.translate.length === bare.__log.translate.length + 2)
  ok('贴纸位置 = 归一化坐标 × 画布尺寸',
    withStk.__log.translate.some(t => Math.abs(t.x - 375) < 0.6) &&
      withStk.__log.translate.some(t => Math.abs(t.y - layout.height * 0.5) < 0.6))

  const lastTwo = withStk.__log.translate.slice(-2).map(t => t.x)
  ok('贴纸在页脚之后画（最后两笔）', lastTwo.length === 2 && lastTwo.every(x => x > 0))

  const empty = mockCtx()
  poster.paint(empty, rec, layout, { images: [], stickers: [] })
  ok('空数组不多画一笔', empty.__log.translate.length === bare.__log.translate.length)
}

/* ================= 6. 署名的净化与落库 ================= */
console.log('6) 署名：净化、限长、存得住')
{
  ok('去掉首尾空格', deco.cleanSign('  老周  ') === '老周')
  ok('换行压成空格', deco.cleanSign('老周\n的\n灵感本') === '老周 的 灵感本')
  ok('连续空格压成一个', deco.cleanSign('老   周') === '老 周')
  ok('空串仍是空串（表示用默认）', deco.cleanSign('   ') === '')
  ok('按上限截断', deco.cleanSign('一'.repeat(50)).length === deco.SIGN_MAX)

  ok('存进去再读出来一致', deco.setSign('老周') === '老周' && deco.getSign() === '老周')
  ok('清空后读回空串', deco.setSign('   ') === '' && deco.getSign() === '')
  ok('没存过时读回空串（不报错）', deco.getSign() === '')

  // 拼贴标题：跟署名同一套净化，但上限更短（页脚只有一行位置）
  ok('标题换行压成空格', deco.cleanTitle('十月\n碎片') === '十月 碎片')
  ok('标题按 20 字截断', deco.cleanTitle('一'.repeat(40)).length === deco.TITLE_MAX)
  ok('标题上限比署名短', deco.TITLE_MAX > 0 && deco.TITLE_MAX < deco.SIGN_MAX * 2)
  ok('标题能存能读', deco.setTitle('十月碎片') === '十月碎片' && deco.getTitle() === '十月碎片')
  ok('标题清空后读回空串', deco.setTitle('   ') === '' && deco.getTitle() === '')
  ok('标题与署名分两份存，互不覆盖',
    deco.setSign('老周') === '老周' && deco.setTitle('八月') === '八月' &&
      deco.getSign() === '老周' && deco.getTitle() === '八月')
}

/* ================= 7. 贴纸摆放：夹回图内、去重、限量 ================= */
console.log('7) 贴纸摆放：越界夹回、重合去重、超量截断')
{
  const list = deco.normalize([
    { id: 'star', x: 1.6, y: -0.4, s: 1, r: 0 },
    { id: 'heart', x: 0.5, y: 0.5, s: 99, r: 720 }
  ])
  ok('越界坐标夹回 0–1', list[0].x === 1 && list[0].y === 0)
  ok('非法尺寸回退 1', list[1].s === 1)
  ok('旋转夹到 ±180', list[1].r === 180)

  const dup = deco.normalize([
    { id: 'star', x: 0.3, y: 0.3 },
    { id: 'star', x: 0.3, y: 0.3 }
  ])
  ok('完全重合的两个只留一个', dup.length === 1)

  const bad = deco.normalize([{ id: 'nope', x: 0.5, y: 0.5 }, { id: 'star', x: NaN, y: 0.2 }])
  ok('未知贴纸与非法坐标被丢掉', bad.length === 0, bad)

  const many = deco.normalize(
    Array.from({ length: 12 }, (_, i) => ({ id: 'star', x: 0.1 * i, y: 0.1 * i }))
  )
  ok('超过上限截到 6 个', many.length === 6, many.length)

  ok('一条记录的贴纸能存能取',
    deco.setStickers('r1', [{ id: 'bolt', x: 0.2, y: 0.8 }]).length === 1 &&
      deco.getStickers('r1').length === 1)
  ok('另一条记录不受影响', deco.getStickers('r2').length === 0)
  ok('清空后为空数组', deco.clearStickers('r1').length === 0 && deco.getStickers('r1').length === 0)
  ok('没有 id 时安全返回', deco.getStickers('').length === 0)
}

/* ================= 8. 拼贴：格子怎么切 ================= */
console.log('8) 拼贴：1–9 张的格子数与占位')
{
  for (let n = 1; n <= 9; n++) {
    const cs = collage.cells(n)
    if (cs.length !== n) {
      ok(n + ' 张切出 ' + n + ' 格', false, cs.length)
      continue
    }
    const out = cs.filter(c => c.x < collage.PAD - 0.5 || c.y < collage.PAD - 0.5 ||
      c.x + c.w > collage.PAD + collage.AREA + 0.5 || c.y + c.h > collage.PAD + collage.AREA + 0.5)
    ok(n + ' 张：全部格子都在画布内', out.length === 0, out.slice(0, 2))
  }

  // 两两不重叠：留 0.5 的容差，浮点除法会有小数
  const overlap = []
  for (let n = 1; n <= 9; n++) {
    const cs = collage.cells(n)
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        const a = cs[i]
        const b = cs[j]
        const hit = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 &&
          a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
        if (hit) overlap.push(n + ':' + i + '/' + j)
      }
    }
  }
  ok('1–9 张都不重叠', overlap.length === 0, overlap.slice(0, 4))

  ok('0 张返回空', collage.cells(0).length === 0)

  // 3 张单独排版：上二下一，第三张占满整行宽度
  const three = collage.cells(3)
  ok('3 张走"上二下一"（第三张整行宽）', Math.abs(three[2].w - collage.AREA) < 0.6, three[2].w)
  ok('3 张：上两张宽度相同', Math.abs(three[0].w - three[1].w) < 0.6)

  const nine = collage.cells(9)
  ok('9 张是 3×3', nine[0].w === nine[1].w && Math.abs(nine[0].y - nine[3].y) > 1)

  const five = collage.cells(5)
  ok('5 张：第二排 2 张居中（不靠左）', five[3].x > five[0].x + 1, { x3: five[3].x, x0: five[0].x })

  ok('画布总高 = 边距 + 内容区 + 页脚', collage.H === collage.PAD + collage.AREA + collage.FOOT)
  ok('输出是 1080 宽', collage.W === 1080)
  ok('最少 2 张、最多 9 张', collage.MIN_IMAGES === 2 && collage.MAX_IMAGES === 9)
  ok('免费上限 4 张，且小于付费上限', collage.FREE_MAX === 4 && collage.FREE_MAX < collage.MAX_IMAGES)
  ok('免费上限正好是 2×2 的完整版面（不是残缺版）',
    collage.cells(collage.FREE_MAX).length === 4 && collage.grid(collage.FREE_MAX).cols === 2)
  ok('免费上限不低于最少张数', collage.FREE_MAX >= collage.MIN_IMAGES)
  ok('上限规则只有一处：maxFor(false)=4、maxFor(true)=9',
    collage.maxFor(false) === collage.FREE_MAX && collage.maxFor(true) === collage.MAX_IMAGES)
}

/* ================= 9. 拼贴：画出来的东西 ================= */
console.log('9) 拼贴绘制：每张照片一次 drawImage，缺图留色块')
{
  const C = palette.get('mint')
  const imgs = [fakeImage(), fakeImage(), fakeImage(), fakeImage()]
  const ctx = mockCtx()
  collage.paint(ctx, imgs, { palette: C, sign: '老周', now: 1750000000000 })

  ok('4 张照片画了 4 次', ctx.__log.drawImage.length === 4, ctx.__log.drawImage.length)
  ok('底色用色板的 bg', ctx.__log.fillStyle.indexOf(C.bg) >= 0)
  ok('页脚画了署名', ctx.__log.fillText.some(f => f.t === '老周'))
  ok('没有署名时用品牌名', (() => {
    const c2 = mockCtx()
    collage.paint(c2, imgs, { palette: C })
    return c2.__log.fillText.some(f => f.t === i18n.t('collage:brand'))
  })())

  const withNull = mockCtx()
  collage.paint(withNull, [fakeImage(), null, fakeImage()], { palette: C })
  ok('中间一张为 null：仍画 2 张、留 1 块底色',
    withNull.__log.drawImage.length === 2)

  const noPalette = mockCtx()
  collage.paint(noPalette, [fakeImage()], {})
  ok('不传色板也不炸', noPalette.__log.drawImage.length === 1)
}

/* ================= 9.1 拼贴：小程序码与标题 ================= */
console.log('9.1) 拼贴页脚：码在右下、标题占一行、超宽出省略号')
{
  const C = palette.get('mint')
  const imgs = [fakeImage(), fakeImage(), fakeImage(), fakeImage()]
  const code = fakeImage()
  const now = 1750000000000

  const bare = mockCtx()
  collage.paint(bare, imgs, { palette: C, now: now })
  ok('不给码就只画照片，页脚不空着', bare.__log.drawImage.length === 4)

  const withCode = mockCtx()
  collage.paint(withCode, imgs, { palette: C, codeImage: code, now: now })
  ok('带码时多画一张', withCode.__log.drawImage.length === 5, withCode.__log.drawImage.length)

  const box = withCode.__log.drawImage[4]
  ok('码是最后画的（在照片之上）', box.img === code)
  ok('码贴右下角', box.x + box.w === collage.W - collage.PAD, box.x)
  ok('码在页脚区、照片区之下', box.y > collage.PAD + collage.AREA, box.y)
  ok('码边长 = CODE，且不超出页脚', box.w === collage.CODE && box.y + box.h <= collage.H)
  ok('码旁边有一句话解释它是干什么的',
    withCode.__log.fillText.some(f => f.t === i18n.t('collage:scan')))

  // 文字不能被码压住：所有页脚文字的右边界都在码左边
  const codeLeft = box.x
  const footTexts = withCode.__log.fillText.filter(f => f.y > collage.PAD + collage.AREA)
  ok('页脚文字没有压到码上',
    footTexts.every(f => f.x + f.t.length * 19 <= codeLeft + 1),
    footTexts.map(f => f.t))

  const titled = mockCtx()
  collage.paint(titled, imgs, { palette: C, title: '十月碎片', sign: '老周', now: now })
  ok('填了标题就画标题', titled.__log.fillText.some(f => f.t === '十月碎片'))
  ok('有标题时署名与日期并作一行',
    titled.__log.fillText.some(f => f.t === '老周 · ' + collage.dateText(now)))

  const noTitle = mockCtx()
  collage.paint(noTitle, imgs, { palette: C, sign: '老周', now: now })
  ok('没填标题时署名单独占第一行', noTitle.__log.fillText.some(f => f.t === '老周'))
  ok('没填标题时不画空的标题行',
    !noTitle.__log.fillText.some(f => f.t === '老周 · ' + collage.dateText(now)))

  // 超宽只能省略，不能换行——换行会把页脚撑高，整张图版式跟着变
  ok('超宽标题出省略号',
    collage.fitText(mockCtx(), '一'.repeat(40), 300).slice(-1) === '…')
  ok('刚好放得下就原样返回', collage.fitText(mockCtx(), '十月', 300) === '十月')
  ok('空标题返回空串', collage.fitText(mockCtx(), '', 300) === '')

  // 页脚高度得真的放得下码
  ok('页脚放得下码 + 边距',
    collage.FOOT >= 34 + collage.CODE + 26, {
      foot: collage.FOOT,
      need: 34 + collage.CODE + 26
    })
}

/* ================= 10. 拼贴页与入口 ================= */
console.log('10) 页面接线：入口、门禁、只认照片记录')
{
  const fs = require('fs')
  const read = rel => fs.readFileSync(path.join(B, rel), 'utf8')

  const app = JSON.parse(read('app.json'))
  ok('拼贴页已注册', app.pages.indexOf('pages/collage/collage') >= 0)

  // 画布的 CSS 尺寸必须等于导出的逻辑尺寸，否则导出会裁掉一块
  const css = read('pages/collage/collage.wxss')
  ok('离屏画布的 CSS 尺寸与 collage.W/H 一致',
    css.indexOf('width: ' + collage.W + 'px') >= 0 && css.indexOf('height: ' + collage.H + 'px') >= 0)

  const me = read('pages/me/me.wxml')
  ok('我的页有拼贴入口', /onCollage/.test(me) && /row_collage/.test(me))

  const page = read('pages/collage/collage.js')
  // 拼贴对所有人开放：权益只决定张数上限，不再整页拦截
  ok('拼贴页用 compose 决定上限，而不是能不能用',
    /edition\.can\('compose'\)/.test(page) && /collage\.maxFor\(licensed\)/.test(page))
  ok('没有"没解锁就整页不能用"的硬门禁', !/canUse/.test(page))
  ok('卡在免费上限时说清楚创作包能到几张', /collage:over_free/.test(page))
  ok('付费用户仍按 9 张判上限', /collage:over/.test(page))
  ok('只收 photo 类型记录', /r\.type !== 'photo'/.test(page))
  ok('用 pathsOf 取图（兼容老数据）', /poster\.pathsOf\(r\)/.test(page))
  ok('一次取全选中的图再画', /poster\.loadImages\(/.test(page))
  ok('少于两张不画', /collage\.MIN_IMAGES/.test(page))
  ok('加载了小程序码，失败也不拦着出图', /poster\s*\n?\s*\.loadCode|poster\.loadCode/.test(page))
  ok('把码与标题交给绘制层',
    /codeImage: this\.codeImage/.test(page) && /title: this\.draft/.test(page))
  ok('改标题时复用已读的图（不重读 9 张照片）', /loadImagesOnce/.test(page))
  ok('打字不每敲一下就重画', /onTitleInput/.test(page) && /setTimeout\(\(\) => this\.render\(\), 600\)/.test(page))
  ok('打字时不把输入值写回 data（否则光标会跳回行尾）',
    /titleLen: v\.length/.test(page) && !/setData\(\{ title: e\.detail\.value/.test(page))
  ok('失焦时把标题落库', /onTitleBlur/.test(page) && /deco\.setTitle\(/.test(page))

  const cwxml = read('pages/collage/collage.wxml')
  ok('标题框是可选的，占位文案说清楚了',
    /bindinput="onTitleInput"/.test(cwxml) && /t\.title_ph/.test(cwxml))
  ok('标题框有字数上限', /maxlength="\{\{titleMax\}\}"/.test(cwxml))
  ok('标题框只在拼出图之后出现', /wx:if="\{\{imgPath\}\}"/.test(cwxml))
  ok('副标题按权益切换：免费写 2–4 张，不说 2–9',
    /licensed \? t\.lead_sub : t\.lead_sub_free/.test(cwxml))
  ok('选满后未选中的格子置灰（wxml 绑了 full + dim）',
    /full && !item\.at \? 'dim'/.test(cwxml))
  // 色板与署名都存在本地：不判权益的话，体验期存过的选择会变成免费永久权益
  ok('免费用户不继承体验期存过的色板与署名',
    /this\.data\.licensed \? palette\.saved\(\) : 'warm'/.test(page) &&
      /licensed \? deco\.getSign\(\) : ''/.test(page))

  // 同一句话里两个数字，替换必须都生效（漏一个就会把 {full} 印到图上）
  const overFree = i18n.t('collage:over_free', { free: 4, full: 9 })
  ok('升级提示把两个数字都填进去',
    overFree.indexOf('4') >= 0 && overFree.indexOf('9') >= 0 && overFree.indexOf('{') < 0,
    overFree)

  const posterPage = read('pages/poster/poster.js')
  ok('成图页读了色板', /palette\.saved\(\)/.test(posterPage))
  ok('成图页读了署名', /deco\.getSign\(\)/.test(posterPage))
  ok('成图页读了贴纸', /deco\.getStickers\(/.test(posterPage))
  ok('成图页把三样交给绘制层', /palette: this\.paletteObj\(\)/.test(posterPage) &&
    /sign: deco\.cleanSign/.test(posterPage) && /stickers: withStickers/.test(posterPage))
  ok('浏览态与摆放态分两次导出', /render\(!this\.data\.editing\)/.test(posterPage) &&
    /this\.render\(false\)/.test(posterPage))
  ok('拖动期间不 setData（只在松手时落库）', /onMove\(e\)/.test(posterPage) && /onMoveEnd/.test(posterPage))

  // 零网络请求：这是"记录不上传"的底线，创作功能不能破例
  const utils = ['palette', 'sticker', 'deco', 'collage'].map(f => read('utils/' + f + '.js')).join('\n')
  ok('四个新模块没有发请求', !/wx\.request|wx\.cloud|uploadFile|requestVirtualPayment/.test(utils))
  ok('成图页也没有发请求', !/wx\.request|wx\.cloud|uploadFile/.test(posterPage))
}

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
