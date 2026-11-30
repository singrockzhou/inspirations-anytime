/**
 * 十二个贴纸（纯矢量，没有一张图片）
 *
 * 为什么不用 PNG：一是不引版权来源不明的素材，二是 12 张 240×240 的透明图
 * 会占掉主包约 150 KB，而矢量绘制在成图上按目标尺寸直接画，放大不糊。
 * 代价是每个形状要自己写路径——这也是这个文件唯一的复杂度所在。
 *
 * 坐标系约定：draw(ctx, cx, cy, size) 先把原点挪到贴纸中心、按 size 缩放，
 * 之后所有路径都写在 [-0.5, 0.5] 的方框里。这样同一份路径在
 * 编辑态（约 150rpx）和成图（150px）里比例完全一致。
 *
 * 颜色只取色板的 accent / accentBg / ink / paper：12 个贴纸各自换一套固定颜色，
 * 换到"夜黑"色板上就会撞色。跟着色板走，六套配色下都不会难看。
 */
const MAX = 6
/** 成图里的基准边长（逻辑 px，750 宽画布下约等于 150rpx） */
const BASE = 150
/** 编辑态缩放的三个档位 */
const SCALES = [0.75, 1, 1.4]

function rr(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

/** 以中心为原点画一个正圆（独立子路径，不和上一段连线） */
function circle(ctx, x, y, r) {
  ctx.moveTo(x + r, y)
  ctx.arc(x, y, r, 0, Math.PI * 2, false)
}

function star(ctx, r1, r2) {
  ctx.beginPath()
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? r1 : r2
    const a = (Math.PI / 5) * i - Math.PI / 2
    const x = Math.cos(a) * r
    const y = Math.sin(a) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
}

/**
 * 贴纸表。name 是 i18n 键（贴纸名要给用户看，切英文时得跟着换）。
 * 每个 draw 只负责路径与填充，不碰文字、不碰外部状态。
 */
const LIST = [
  {
    id: 'star',
    name: 'create:st_star',
    draw: function (ctx, C) {
      ctx.fillStyle = C.accent
      star(ctx, 0.46, 0.19)
      ctx.fill()
    }
  },
  {
    id: 'heart',
    name: 'create:st_heart',
    draw: function (ctx, C) {
      ctx.beginPath()
      ctx.moveTo(0, 0.36)
      ctx.bezierCurveTo(-0.48, 0.02, -0.30, -0.36, 0, -0.14)
      ctx.bezierCurveTo(0.30, -0.36, 0.48, 0.02, 0, 0.36)
      ctx.closePath()
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  },
  {
    id: 'cloud',
    name: 'create:st_cloud',
    draw: function (ctx, C) {
      // 只填充不描边：三个圆 + 一个方底是同一种颜色的并集，
      // 一旦描边就会把内部的三段圆弧也画出来，云会变成三个套着的圈
      ctx.beginPath()
      circle(ctx, -0.15, 0.04, 0.17)
      circle(ctx, 0.05, -0.08, 0.22)
      circle(ctx, 0.24, 0.06, 0.15)
      ctx.moveTo(-0.30, 0.04)
      ctx.lineTo(0.36, 0.04)
      ctx.lineTo(0.36, 0.21)
      ctx.lineTo(-0.30, 0.21)
      ctx.closePath()
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  },
  {
    id: 'bolt',
    name: 'create:st_bolt',
    draw: function (ctx, C) {
      ctx.beginPath()
      ctx.moveTo(0.08, -0.46)
      ctx.lineTo(-0.24, 0.06)
      ctx.lineTo(-0.03, 0.06)
      ctx.lineTo(-0.10, 0.46)
      ctx.lineTo(0.26, -0.10)
      ctx.lineTo(0.04, -0.10)
      ctx.closePath()
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  },
  {
    id: 'sun',
    name: 'create:st_sun',
    draw: function (ctx, C) {
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.055
      ctx.lineCap = 'round'
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i
        ctx.beginPath()
        ctx.moveTo(Math.cos(a) * 0.29, Math.sin(a) * 0.29)
        ctx.lineTo(Math.cos(a) * 0.45, Math.sin(a) * 0.45)
        ctx.stroke()
      }
      ctx.beginPath()
      circle(ctx, 0, 0, 0.19)
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  },
  {
    id: 'moon',
    name: 'create:st_moon',
    draw: function (ctx, C) {
      ctx.beginPath()
      ctx.arc(0, 0, 0.40, 0, Math.PI * 2, false)
      ctx.moveTo(0.20 + 0.34, -0.08)
      ctx.arc(0.20, -0.08, 0.34, 0, Math.PI * 2, true)
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  },
  {
    id: 'flower',
    name: 'create:st_flower',
    draw: function (ctx, C) {
      ctx.beginPath()
      for (let i = 0; i < 5; i++) {
        const a = (Math.PI * 2 * i) / 5 - Math.PI / 2
        circle(ctx, Math.cos(a) * 0.22, Math.sin(a) * 0.22, 0.17)
      }
      ctx.fillStyle = C.accent
      ctx.fill()
      ctx.beginPath()
      circle(ctx, 0, 0, 0.13)
      ctx.fillStyle = C.accentBg
      ctx.fill()
    }
  },
  {
    id: 'leaf',
    name: 'create:st_leaf',
    draw: function (ctx, C) {
      ctx.beginPath()
      ctx.moveTo(0, -0.44)
      ctx.bezierCurveTo(0.40, -0.30, 0.42, 0.16, 0, 0.44)
      ctx.bezierCurveTo(-0.42, 0.16, -0.40, -0.30, 0, -0.44)
      ctx.closePath()
      ctx.fillStyle = C.accent
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(0, -0.34)
      ctx.lineTo(0, 0.34)
      ctx.strokeStyle = C.paper
      ctx.lineWidth = 0.03
      ctx.stroke()
    }
  },
  {
    id: 'cup',
    name: 'create:st_cup',
    draw: function (ctx, C) {
      ctx.beginPath()
      circle(ctx, 0.24, 0.08, 0.13)
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.06
      ctx.stroke()
      rr(ctx, -0.32, -0.10, 0.48, 0.42, 0.08)
      ctx.fillStyle = C.paper
      ctx.fill()
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.05
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-0.14, -0.20)
      ctx.quadraticCurveTo(-0.06, -0.30, -0.14, -0.40)
      ctx.moveTo(0.04, -0.20)
      ctx.quadraticCurveTo(0.12, -0.30, 0.04, -0.40)
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.035
      ctx.lineCap = 'round'
      ctx.stroke()
    }
  },
  {
    id: 'bulb',
    name: 'create:st_bulb',
    draw: function (ctx, C) {
      ctx.beginPath()
      circle(ctx, 0, -0.10, 0.24)
      ctx.fillStyle = C.accentBg
      ctx.fill()
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.05
      ctx.stroke()
      rr(ctx, -0.11, 0.16, 0.22, 0.16, 0.04)
      ctx.fillStyle = C.accent
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(-0.04, 0.11)
      ctx.lineTo(-0.04, 0.02)
      ctx.moveTo(0.04, 0.11)
      ctx.lineTo(0.04, 0.02)
      ctx.strokeStyle = C.ink
      ctx.lineWidth = 0.03
      ctx.stroke()
    }
  },
  {
    id: 'crown',
    name: 'create:st_crown',
    draw: function (ctx, C) {
      ctx.beginPath()
      ctx.moveTo(-0.36, 0.22)
      ctx.lineTo(-0.36, -0.18)
      ctx.lineTo(-0.17, 0.02)
      ctx.lineTo(0, -0.32)
      ctx.lineTo(0.17, 0.02)
      ctx.lineTo(0.36, -0.18)
      ctx.lineTo(0.36, 0.22)
      ctx.closePath()
      ctx.fillStyle = C.accent
      ctx.fill()
      ctx.beginPath()
      circle(ctx, -0.36, -0.22, 0.05)
      circle(ctx, 0, -0.36, 0.05)
      circle(ctx, 0.36, -0.22, 0.05)
      ctx.fillStyle = C.accentBg
      ctx.fill()
    }
  },
  {
    id: 'bubble',
    name: 'create:st_bubble',
    draw: function (ctx, C) {
      rr(ctx, -0.36, -0.34, 0.72, 0.50, 0.14)
      ctx.fillStyle = C.paper
      ctx.fill()
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.05
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-0.12, 0.16)
      ctx.lineTo(0.04, 0.16)
      ctx.lineTo(-0.06, 0.34)
      ctx.closePath()
      ctx.fillStyle = C.paper
      ctx.fill()
      ctx.strokeStyle = C.accent
      ctx.lineWidth = 0.05
      ctx.lineCap = 'round'
      ctx.stroke()
      ctx.beginPath()
      circle(ctx, -0.14, -0.09, 0.045)
      circle(ctx, 0, -0.09, 0.045)
      circle(ctx, 0.14, -0.09, 0.045)
      ctx.fillStyle = C.accent
      ctx.fill()
    }
  }
]

const INDEX = {}
LIST.forEach(s => {
  INDEX[s.id] = s
})

function list() {
  return LIST.slice()
}

function get(id) {
  return INDEX[id] || null
}

function exists(id) {
  return !!INDEX[id]
}

/**
 * 画一个贴纸。调用方负责 save/restore 与位移，这里只做缩放。
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} id
 * @param {number} cx 中心 x（逻辑 px）
 * @param {number} cy 中心 y
 * @param {number} size 边长
 * @param {object} C 色板
 * @param {number} rot 旋转角度（度）
 */
function paint(ctx, id, cx, cy, size, C, rot) {
  const s = get(id)
  if (!s || !ctx) return false
  const box = Math.max(8, size || BASE)
  ctx.save()
  ctx.translate(cx, cy)
  if (rot) ctx.rotate((rot * Math.PI) / 180)
  ctx.scale(box, box)
  s.draw(ctx, C)
  ctx.restore()
  return true
}

/**
 * 摆放位置是否在图内。编辑态可能把贴纸拖出边界，导出前统一夹回来，
 * 免得成图上出现"半个贴纸贴在边缘外"。
 * @param {Array<{x:number,y:number}>} placed x/y 是中心点，归一化 0–1
 * @param {number} margin 允许溢出比例
 */
function clampAll(placed, margin) {
  const m = typeof margin === 'number' ? margin : 0
  return (placed || []).map(p => {
    const x = Math.min(1 + m, Math.max(-m, Number(p.x) || 0))
    const y = Math.min(1 + m, Math.max(-m, Number(p.y) || 0))
    return Object.assign({}, p, { x: x, y: y })
  })
}

module.exports = {
  MAX,
  BASE,
  SCALES,
  LIST,
  list,
  get,
  exists,
  paint,
  clampAll
}
