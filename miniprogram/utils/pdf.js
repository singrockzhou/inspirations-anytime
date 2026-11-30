/**
 * 极简多页 PDF 拼装：把成册每页导出的 JPG 原样塞进一个 PDF
 *
 * 为什么自己拼而不用库：
 *   小程序里能引的 PDF 库要么带字体子集（几 MB，主包放不下），
 *   要么要在服务端跑（本项目没有服务器，见 docs/商业化预留.md）。
 *   而「每页一张 JPG」这个场景有个捷径——PDF 的图像对象可以直接
 *   用 /Filter /DCTDecode 引用 JPEG 原始字节，解码交给阅读器。
 *   所以不需要重新编码、不需要画字、不需要字体，只剩拼字节。
 *
 * 只有三件真要做的事：
 *   1) 从 JPG 里读出版面尺寸（SOF 段），决定这一页的 MediaBox
 *   2) 按 PDF 的对象语法拼出 catalog / pages / page / contents / image
 *   3) 写出交叉引用表（xref）——每个对象的字节偏移都要精确，
 *      错一个字节阅读器就报"文件已损坏"。这张表是本模块最容易写错的地方，
 *      tools/pdf.test.js 会反向解析 xref 并逐个校验偏移是否真的落在 "N 0 obj" 上。
 *
 * 页面尺寸不用 A4：成册每页是 750×(620~2050) 的手机比例长图，
 * 塞进 A4 会剩一半白边。这里固定页宽、按图片纵横比算页高，
 * 于是每一页的"物理字号"是同一个（都来自 750 逻辑宽），翻页时不会忽大忽小。
 */

/** A4 的宽（pt）。只借这个数当"页宽基准"，不借 A4 的固定页高 */
const PT_WIDTH = 595.28
/** 单页最小高度（pt）：一页不足 60pt 时阅读器会当成异常页 */
const MIN_PT_H = 60

function ascii(text) {
  const s = String(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

/**
 * 从 JPEG 字节里读宽高与通道数。
 * 只走段头，不解压——SOF0/SOF2 的段头里就写着尺寸。
 * @param {Uint8Array} data
 * @returns {{width:number, height:number, comps:number}|null}
 */
function parseJpeg(data) {
  if (!data || data.length < 4) return null
  if (data[0] !== 0xff || data[1] !== 0xd8) return null

  let i = 2
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) {
      i++
      continue
    }
    let m = data[i + 1]
    // 段之间允许出现连续的 0xFF 填充字节
    while (m === 0xff && i + 2 < data.length) {
      i++
      m = data[i + 1]
    }
    // 无长度的标记：SOI / TEM / RSTn
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2
      continue
    }
    // SOS 之后是压缩数据，尺寸一定已经在 SOF 里读到过了
    if (m === 0xd9 || m === 0xda) return null

    const len = (data[i + 2] << 8) | data[i + 3]
    if (len < 2) return null

    // SOF0~SOF15，排除 DHT(C4)、JPG(C8)、DAC(CC)
    const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
    if (isSof) {
      const h = (data[i + 5] << 8) | data[i + 6]
      const w = (data[i + 7] << 8) | data[i + 8]
      const comps = data[i + 9]
      if (!w || !h || !comps) return null
      return { width: w, height: h, comps: comps }
    }
    i += 2 + len
  }
  return null
}

function colorSpace(comps) {
  if (comps === 1) return '/DeviceGray'
  if (comps === 4) return '/DeviceCMYK'
  return '/DeviceRGB'
}

/** 左补零到固定宽度。不用 padStart：那是 ES2017 的内置方法，
 *  开发者工具的 es6 转换只管语法不管内置对象，老 iOS 上会 undefined */
function pad0(n, width) {
  let s = String(n)
  while (s.length < width) s = '0' + s
  return s
}

function pt(n) {
  // 两位小数足够：1190.56 与 1190.6 在屏幕上看不出差别，但能省下几十字节
  return (Math.round(n * 100) / 100).toFixed(2)
}

/**
 * 拼一个 PDF。
 * @param {Array<{data:Uint8Array}>} items 每页一张 JPG 的原始字节
 * @param {{pageWidth?:number, minPageHeight?:number}} opts
 * @returns {{bytes:Uint8Array, pageCount:number, sizes:Array<{w:number,h:number}>}|null}
 *          返回 null 表示没有可用页面
 */
function build(items, opts) {
  const o = opts || {}
  const pageW = o.pageWidth || PT_WIDTH
  const minH = o.minPageHeight || MIN_PT_H

  // 读不出尺寸的图直接丢：宁可少一页，也不能生成一个打不开的 PDF
  const pages = []
  ;(items || []).forEach(it => {
    if (!it || !it.data || !it.data.length) return
    const info = parseJpeg(it.data)
    if (!info) return
    pages.push({
      data: it.data,
      pxW: info.width,
      pxH: info.height,
      comps: info.comps,
      w: pageW,
      h: Math.max(minH, (pageW * info.height) / info.width)
    })
  })
  if (!pages.length) return null

  const chunks = []
  let len = 0
  const push = c => {
    chunks.push(c)
    len += c.length
  }
  const offsets = {}

  function obj(n, parts) {
    offsets[n] = len
    push(ascii(n + ' 0 obj\n'))
    parts.forEach(p => push(p))
    push(ascii('\nendobj\n'))
  }

  // 头部：%PDF-1.4 + 一段注释（二进制标记，告诉传输工具这不是纯文本）
  push(ascii('%PDF-1.4\n'))
  push(ascii('%\u00e2\u00e3\u00cf\u00d3\n'))

  const count = pages.length
  const total = 2 + count * 3

  // 1: catalog，2: pages
  obj(1, [ascii('<< /Type /Catalog /Pages 2 0 R >>')])
  obj(2, [
    ascii(
      '<< /Type /Pages /Count ' +
        count +
        ' /Kids [ ' +
        pages.map((p, i) => 3 + i * 3 + ' 0 R').join(' ') +
        ' ] >>'
    )
  ])

  pages.forEach((p, i) => {
    const nPage = 3 + i * 3
    const nCont = nPage + 1
    const nImg = nPage + 2
    const content = ascii('q\n' + pt(p.w) + ' 0 0 ' + pt(p.h) + ' 0 0 cm\n/Im0 Do\nQ\n')

    obj(nPage, [
      ascii(
        '<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ' +
          pt(p.w) +
          ' ' +
          pt(p.h) +
          ' ] /Resources << /XObject << /Im0 ' +
          nImg +
          ' 0 R >> >> /Contents ' +
          nCont +
          ' 0 R >>'
      )
    ])

    obj(nCont, [ascii('<< /Length ' + content.length + ' >>\nstream\n'), content, ascii('endstream')])

    obj(nImg, [
      ascii(
        '<< /Type /XObject /Subtype /Image /Width ' +
          p.pxW +
          ' /Height ' +
          p.pxH +
          ' /ColorSpace ' +
          colorSpace(p.comps) +
          ' /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
          p.data.length +
          ' >>\nstream\n'
      ),
      p.data,
      ascii('\nendstream')
    ])
  })

  // 交叉引用表：每行必须正好 20 字节，偏移必须正好指向 "N 0 obj" 的第一个字节
  const xrefAt = len
  push(ascii('xref\n0 ' + (total + 1) + '\n'))
  push(ascii('0000000000 65535 f \n'))
  for (let n = 1; n <= total; n++) {
    const off = offsets[n]
    if (typeof off !== 'number') {
      // 编号断了就是拼装 bug，早点炸掉好过产出一个打不开的文件
      throw new Error('pdf: object ' + n + ' was never written')
    }
    push(ascii(pad0(off, 10) + ' 00000 n \n'))
  }

  push(ascii('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n'))

  const bytes = new Uint8Array(len)
  let at = 0
  chunks.forEach(c => {
    bytes.set(c, at)
    at += c.length
  })

  return {
    bytes: bytes,
    pageCount: count,
    sizes: pages.map(p => ({ w: Math.round(p.w * 100) / 100, h: Math.round(p.h * 100) / 100 }))
  }
}

/**
 * base64 → 字节。只在读文件那一侧用得到：wx.getFileSystemManager().readFileSync
 * 给 encoding 时返回字符串，不给时返回 ArrayBuffer，两种都统一成 Uint8Array
 * @param {string} b64
 * @returns {Uint8Array}
 */
function fromBase64(b64) {
  const s = String(b64 || '')
  if (typeof wx !== 'undefined' && wx.base64ToArrayBuffer) {
    return new Uint8Array(wx.base64ToArrayBuffer(s))
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let buf = 0
  let bits = 0
  let at = 0
  for (let i = 0; i < clean.length; i++) {
    buf = (buf << 6) | chars.indexOf(clean[i])
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (buf >> bits) & 0xff
    }
  }
  return out.subarray(0, at)
}

/** 读文件 → 字节；node 侧没有 wx 时返回 null（测试会绕过它） */
function readBytes(path) {
  if (typeof wx === 'undefined' || !wx.getFileSystemManager) return null
  const raw = wx.getFileSystemManager().readFileSync(path)
  if (raw instanceof Uint8Array) return raw
  return new Uint8Array(raw)
}

/**
 * 时间戳片段（YYYYMMDD-HHmm）。文件名由调用方拼——这里只出数字，
 * 前缀是要给用户看的字，得走 i18n，不能写死在字节模块里。
 */
function stamp(ts) {
  const d = new Date(ts || Date.now())
  const p = n => (n < 10 ? '0' + n : '' + n)
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes())
}

module.exports = {
  PT_WIDTH,
  MIN_PT_H,
  parseJpeg,
  build,
  fromBase64,
  readBytes,
  stamp
}
