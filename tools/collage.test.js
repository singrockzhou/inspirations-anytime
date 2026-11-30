/**
 * 拼贴页的付费边界：免费 4 张、创作包 9 张。
 *
 * 这个文件跟 create.test.js 的分工不同：那边是对源码做正则断言（便宜，但
 * 逻辑写反了也照样通过），这里真的把页面逻辑跑起来——mock 掉 utils 之后
 * 加载 pages/collage/collage.js，调 onLoad + onToggle，数到底能选几张。
 *
 * 为什么要单独一个文件：页面代码在 require 时就要拿到 `Page` 与 `wx` 全局，
 * 硬塞进 create.test.js 会把那边的模块缓存弄脏。
 */
const path = require('path')
const Module = require('module')

const B = path.join(__dirname, '..', 'miniprogram')

/* ------------------------------ 运行期状态 ------------------------------ */
let LICENSED = false
let TITLE = ''

/* ------------------------------ 依赖替身 ------------------------------ */
const REAL = {
  collage: require(path.join(B, 'utils/collage.js'))
}

const MOCKS = {
  '../../utils/collage': REAL.collage,
  '../../utils/store': { list: () => [], get: () => null },
  '../../utils/poster': { pathsOf: () => [] },
  '../../utils/palette': { saved: () => 'warm', get: () => ({ accent: '#C4713F' }) },
  '../../utils/deco': {
    TITLE_MAX: 20,
    getTitle: () => TITLE,
    setTitle: v => {
      TITLE = String(v || '').slice(0, 20)
      return TITLE
    },
    getSign: () => ''
  },
  '../../utils/edition': { can: () => LICENSED },
  '../../utils/dialog': { confirm: () => Promise.resolve({ confirmed: false }) },
  '../../utils/i18n': { pack: () => ({}), t: k => k, title: () => {} }
}

const PAGE_FILE = path.join(B, 'pages/collage/collage.js')

const origLoad = Module._load
Module._load = function (request, parent) {
  const from = (parent && parent.filename) || ''
  // 只拦页面自己的 require，utils 之间的依赖照样走真实模块
  if (from === PAGE_FILE && MOCKS[request]) return MOCKS[request]
  return origLoad.apply(this, arguments)
}

/* ------------------------------ 假 Page ------------------------------ */
let cfg = null
global.Page = function (obj) {
  cfg = obj
}
global.wx = {
  getStorageSync: () => '',
  setStorageSync: () => true,
  removeStorageSync: () => true
}

require(PAGE_FILE)
Module._load = origLoad

/* ------------------------------ 断言器 ------------------------------ */
let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log('  ✓ ' + name)
  } else {
    fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  -> ' + JSON.stringify(extra)))
  }
}

/** 造一个够用的页面实例：data 深拷一份，setData 直接合并 */
function instance() {
  const p = Object.create(cfg)
  p.data = JSON.parse(JSON.stringify(cfg.data))
  p.setData = function (o) {
    Object.assign(this.data, o)
  }
  // 只测选图边界，不真的去画图
  p.schedule = function () {}
  p.render = function () {
    return Promise.resolve()
  }
  p.onLoad()
  return p
}

function tap(p, id) {
  p.onToggle({ currentTarget: { dataset: { id: id } } })
}

/* ------------------------------ 1. 免费 ------------------------------ */
console.log('1) 免费用户：能拼，但停在 4 张')
{
  LICENSED = false
  const p = instance()

  ok('上限取自 edition + collage.maxFor，不是页面写死', p.data.max === 4, p.data.max)
  ok('未付费标记为 false', p.data.licensed === false)

  tap(p, 'a')
  tap(p, 'b')
  ok('两张都收下（免费用户也能正常拼）', p.data.count === 2, p.data.count)

  tap(p, 'c')
  tap(p, 'd')
  ok('四张都收下', p.data.count === 4, p.data.count)
  ok('选满了就把剩下的格子置灰', p.data.full === true)

  tap(p, 'e')
  ok('第五张被挡住', p.data.count === 4, p.data.count)
  ok('挡住时说清楚创作包能到几张', p.data.note === 'collage:over_free', p.data.note)
  ok('被挡的那张没有混进已选', p.picked.indexOf('e') < 0, p.picked)

  // 取消一张之后应该又能选回来
  tap(p, 'd')
  ok('取消一张后解除置灰', p.data.full === false)
  tap(p, 'e')
  ok('取消一张后可以换一张进来', p.picked.indexOf('e') >= 0 && p.data.count === 4, p.picked)
}

/* ------------------------------ 2. 付费 ------------------------------ */
console.log('2) 创作包：能到 9 张')
{
  LICENSED = true
  const p = instance()

  ok('上限变成 9', p.data.max === 9, p.data.max)

  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
  ids.forEach(id => tap(p, id))
  ok('九张全收下', p.data.count === 9, p.data.count)
  ok('到 9 张才置灰（不是按免费的 4 张）', p.data.full === true)

  tap(p, 'j')
  ok('第十张被挡住', p.data.count === 9, p.data.count)
  ok('付费用户的提示是"最多 9 张"，不带升级话术', p.data.note === 'collage:over', p.data.note)
}

/* ------------------------------ 3. 最少两张 ------------------------------ */
console.log('3) 少于两张不画，且不误报超限')
{
  LICENSED = false
  const p = instance()
  tap(p, 'a')
  ok('只选一张时提示"至少要两张"', p.data.note === 'collage:need', p.data.note)
  ok('一张时不产出图', p.data.imgPath === '')
}

/* ------------------------------ 4. 标题 ------------------------------ */
console.log('4) 标题：可选、限长、跟署名分开')
{
  LICENSED = false
  TITLE = ''
  const p = instance()
  ok('没存过标题时是空串', p.data.title === '' && p.data.titleLen === 0)

  p.onTitleInput({ detail: { value: '十月碎片' } })
  ok('打字只更新计数，不回写 value（避免光标跳到行尾）',
    p.data.titleLen === 4 && p.data.title === '')
  ok('草稿放在实例上，重画时用得上', p.draft === '十月碎片')

  p.onTitleBlur({ detail: { value: '十月碎片' } })
  ok('失焦才落库', p.data.title === '十月碎片' && TITLE === '十月碎片')

  ok('上限是 20 字（跟 deco 的 TITLE_MAX 同一个数）', p.data.titleMax === 20, p.data.titleMax)
}

console.log('')
if (fails.length) {
  console.log(fails.length + ' 条失败：')
  fails.forEach(f => console.log('  - ' + f))
  process.exit(1)
}
console.log(pass + ' passed, 0 failed')
