/**
 * 创作装饰的存取：署名 + 每条记录的贴纸摆放
 *
 * 为什么署名和贴纸分开存：
 *   署名是"我是谁"，换一条记录不该变，所以存全局一份；
 *   贴纸是"这张图想怎么装饰"，属于单条记录，按 id 存。
 * 色板走 palette.js 自己那份（它还要被成册读取）。
 *
 * 所有写入口都做一遍净化。理由不是"防止用户输入非法"，而是这三样东西最后
 * 会被画进图片：一个带换行的署名会顶穿页脚，一个越界的坐标会让贴纸跑到图外，
 * 一个失效的贴纸 id 会让绘制返回 false 而页面还显示着"已放 3 个"。
 */
const sticker = require('./sticker')

const KEY_SIGN = 'poster.sign.v1'
const KEY_STK = 'poster.stickers.v1'
const KEY_TITLE = 'collage.title.v1'
/** 署名长度上限：页脚左侧从 60 到 690 的可用宽度，17 个汉字就到头了 */
const SIGN_MAX = 16
/**
 * 拼贴标题上限 20 字。1080 宽的页脚里 34px 字号一行能放 20 个汉字，
 * 再多就要吃省略号——拼贴是随手图，写长文的人该去用成册。
 */
const TITLE_MAX = 20

function raw(key) {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    return wx.getStorageSync(key) || null
  } catch (e) {
    return null
  }
}

function write(key, val) {
  try {
    if (typeof wx === 'undefined' || !wx.setStorageSync) return false
    wx.setStorageSync(key, val)
    return true
  } catch (e) {
    return false
  }
}

/**
 * 净化一段会被画进图里的文字：去掉换行与控制字符、压掉多余空格、按字数截断。
 * 返回空串表示"没填"，不是一个错误状态。
 */
function cleanText(text, max) {
  const s = String(text || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return ''
  return s.slice(0, max)
}

/** 净化署名。空串 = 用默认品牌名 */
function cleanSign(text) {
  return cleanText(text, SIGN_MAX)
}

/** 净化拼贴标题。空串 = 不画标题，署名升一格显示 */
function cleanTitle(text) {
  return cleanText(text, TITLE_MAX)
}

function getSign() {
  return cleanSign(raw(KEY_SIGN))
}

function setSign(text) {
  const s = cleanSign(text)
  if (!s) {
    try {
      if (typeof wx !== 'undefined' && wx.removeStorageSync) wx.removeStorageSync(KEY_SIGN)
    } catch (e) {
      /* 清不掉也无所谓：读的时候 cleanSign 会把空串当默认 */
    }
    return ''
  }
  write(KEY_SIGN, s)
  return s
}

function getTitle() {
  return cleanTitle(raw(KEY_TITLE))
}

/** 拼贴标题单独存一份：它只属于"这一张拼贴"，跟署名不是同一件事 */
function setTitle(text) {
  const s = cleanTitle(text)
  if (!s) {
    try {
      if (typeof wx !== 'undefined' && wx.removeStorageSync) wx.removeStorageSync(KEY_TITLE)
    } catch (e) {
      /* 同上：读的时候 cleanTitle 会把空串当好 */
    }
    return ''
  }
  write(KEY_TITLE, s)
  return s
}

/** 一条记录最多几个贴纸：再多就会盖住正文，也不像装饰了 */
const MAX_PER_RECORD = sticker.MAX
function normalize(list) {
  const out = []
  const seen = {}
  ;(list || []).forEach(p => {
    if (!p || !sticker.exists(p.id)) return
    if (out.length >= MAX_PER_RECORD) return
    const x = Number(p.x)
    const y = Number(p.y)
    if (!isFinite(x) || !isFinite(y)) return
    const s = sticker.SCALES.indexOf(p.s) >= 0 ? p.s : 1
    let r = Number(p.r)
    if (!isFinite(r)) r = 0
    r = Math.max(-180, Math.min(180, r))
    // 同一张贴纸允许放两次，但位置完全重合的丢掉——那一定是连点了两下
    const key = p.id + '@' + x.toFixed(3) + ',' + y.toFixed(3)
    if (seen[key]) return
    seen[key] = true
    out.push({ id: p.id, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), s: s, r: r })
  })
  return out
}

function getStickers(recordId) {
  const all = raw(KEY_STK)
  if (!all || typeof all !== 'object' || !recordId) return []
  return normalize(all[recordId])
}

function setStickers(recordId, list) {
  if (!recordId) return []
  const all = raw(KEY_STK)
  const map = all && typeof all === 'object' ? all : {}
  const clean = normalize(list)
  if (clean.length) map[recordId] = clean
  else delete map[recordId]
  write(KEY_STK, map)
  return clean
}

function clearStickers(recordId) {
  return setStickers(recordId, [])
}

module.exports = {
  KEY_SIGN,
  KEY_STK,
  KEY_TITLE,
  SIGN_MAX,
  TITLE_MAX,
  MAX_PER_RECORD,
  cleanText,
  cleanSign,
  cleanTitle,
  getSign,
  setSign,
  getTitle,
  setTitle,
  normalize,
  getStickers,
  setStickers,
  clearStickers
}
