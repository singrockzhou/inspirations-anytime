/**
 * PDF 拼装：不看代码"长得对不对"，而是把自己的产物当文件解析回来。
 *
 * 手写 PDF 只有一个地方会致命——交叉引用表（xref）里每个对象的字节偏移。
 * 偏移错一个字节，阅读器报"文件已损坏"，而且报错信息不会告诉你是哪一页。
 * 所以这里的做法是：拼完之后按 xref 逐条回读，断言每个偏移真的落在 "N 0 obj" 上，
 * 再核对 /Length 与真实流长度一致、图像流字节与原 JPEG 逐字节相同。
 *
 * 另外验证"读不出尺寸的图不塞进去"：宁可少一页，也不能产出打不开的文件。
 */
const path = require('path')
const pdf = require(path.join(__dirname, '..', 'miniprogram/utils/pdf.js'))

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

/* ------------------------------ 造字节 ------------------------------ */

/** 合成一个只带段头的 JPEG：解析器只看 SOF，不需要真的能解码 */
function fakeJpeg(w, h, comps, opt) {
  const o = opt || {}
  const marker = o.sof || 0xc0
  const head = [0xff, 0xd8]
  // APP0，长度 16（含长度字段自身 2 字节）
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]
  const sofLen = 8 + comps * 3
  const sof = [0xff, marker, sofLen >> 8, sofLen & 0xff, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, comps]
  for (let i = 0; i < comps; i++) sof.push(1, 0x11, 0)
  // SOS 之后是压缩数据，随便给点字节
  const sos = [0xff, 0xda, 0x00, 0x0c, 1, 1, 0x00, 0, 63, 0]
  const body = o.body || [1, 2, 3, 4, 5, 6, 7, 8]
  const tail = o.noEoi ? [] : [0xff, 0xd9]
  return Uint8Array.from(head.concat(app0, sof, sos, body, tail))
}

function readAscii(bytes, from, to) {
  let s = ''
  for (let i = from; i < to && i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return s
}

function indexOf(bytes, str, from) {
  const pat = str.split('').map(c => c.charCodeAt(0))
  const start = from || 0
  for (let i = start; i <= bytes.length - pat.length; i++) {
    let hit = true
    for (let k = 0; k < pat.length; k++) {
      if (bytes[i + k] !== pat[k]) {
        hit = false
        break
      }
    }
    if (hit) return i
  }
  return -1
}

/** 把 PDF 解析成 { objects:{n:{offset, head}}, trailer, startxref, size } */
function parsePdf(bytes) {
  const text = readAscii(bytes, 0, bytes.length)
  const sx = text.lastIndexOf('startxref')
  const startxref = parseInt(text.slice(sx + 9).trim(), 10)
  const xrefBody = text.slice(startxref)
  const head = /^xref\n0 (\d+)\n/.exec(xrefBody)
  const size = head ? parseInt(head[1], 10) : 0
  const rows = []
  const entryRe = /(\d{10}) (\d{5}) ([fn]) /g
  let m
  while ((m = entryRe.exec(xrefBody))) rows.push({ offset: parseInt(m[1], 10), gen: m[2], type: m[3] })

  const objects = {}
  for (let n = 1; n < rows.length; n++) {
    const off = rows[n].offset
    objects[n] = { offset: off, head: readAscii(bytes, off, off + 24) }
  }
  const tsize = /\/Size (\d+)/.exec(text.slice(text.lastIndexOf('trailer')))
  return {
    bytes: bytes,
    size: size,
    trailerSize: tsize ? parseInt(tsize[1], 10) : 0,
    startxref: startxref,
    rows: rows,
    objects: objects,
    text: text
  }
}

/** 从对象字典里取一个整数键 */
function dictInt(head, key) {
  const m = new RegExp('/' + key + ' (\\d+)').exec(head)
  return m ? parseInt(m[1], 10) : null
}

/* ------------------------------ 1. JPEG 段头解析 ------------------------------ */
console.log('1) 从 JPG 段头读尺寸')
{
  const j = pdf.parseJpeg(fakeJpeg(750, 1000, 3))
  ok('SOF0 读出 750×1000', j && j.width === 750 && j.height === 1000, j)
  ok('通道数 3（canvas 导出的是 YCbCr）', j && j.comps === 3, j)

  const gray = pdf.parseJpeg(fakeJpeg(64, 32, 1))
  ok('灰度图通道数 1', gray && gray.comps === 1 && gray.width === 64, gray)

  const prog = pdf.parseJpeg(fakeJpeg(120, 240, 3, { sof: 0xc2 }))
  ok('渐进式 JPEG（SOF2）也能读', prog && prog.width === 120 && prog.height === 240, prog)

  ok('不是 JPEG 就返回 null', pdf.parseJpeg(Uint8Array.from([1, 2, 3, 4])) === null)
  ok('空数据返回 null', pdf.parseJpeg(null) === null && pdf.parseJpeg(new Uint8Array(0)) === null)

  // 只有 SOI + 半截 SOF：宁可返回 null，也不要读出一个错的尺寸
  const broken = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
  ok('段头被截断时返回 null', pdf.parseJpeg(broken) === null)

  // 尺寸为 0 的 SOF 是坏文件
  ok('宽高为 0 时返回 null', pdf.parseJpeg(fakeJpeg(0, 100, 3)) === null, pdf.parseJpeg(fakeJpeg(0, 100, 3)))
}

/* ------------------------------ 2. 结构 ------------------------------ */
console.log('\n2) PDF 结构：xref 偏移、/Length、/Count')
{
  const a = fakeJpeg(750, 1000, 3, { body: [9, 9, 9] })
  const b = fakeJpeg(750, 620, 3, { body: [7, 7] })
  const c = fakeJpeg(750, 2044, 3)
  const out = pdf.build([{ data: a }, { data: b }, { data: c }])
  ok('三页都收下了', out && out.pageCount === 3, out && out.pageCount)

  const p = parsePdf(out.bytes)
  ok('以 %PDF-1.4 开头', p.text.slice(0, 8) === '%PDF-1.4', p.text.slice(0, 8))
  ok('以 %%EOF 结尾', p.text.trimEnd().endsWith('%%EOF'))
  ok('xref 里 0 号是空闲项', p.rows[0].type === 'f' && p.rows[0].offset === 0, p.rows[0])
  ok('对象总数 = 2 + 3×页数', p.rows.length === 1 + 2 + 3 * 3, p.rows.length)
  ok('trailer /Size = 对象总数 + 1', p.trailerSize === p.rows.length, {
    trailer: p.trailerSize,
    xref: p.rows.length
  })

  // 这一条是本模块的命门：偏移错一个字节阅读器就打不开
  let bad = []
  Object.keys(p.objects).forEach(n => {
    const o = p.objects[n]
    if (!o.head.startsWith(n + ' 0 obj')) bad.push({ n: n, at: o.offset, got: o.head.slice(0, 12) })
  })
  ok('每个 xref 偏移都真的指向 "N 0 obj"', bad.length === 0, bad)

  ok('startxref 指向 xref 关键字', p.bytes.slice(p.startxref, p.startxref + 4).every((v, i) => v === 'xref'.charCodeAt(i)))

  const pagesHead = readAscii(out.bytes, p.objects[2].offset, p.objects[2].offset + 200)
  ok('/Count 与实际页数一致', dictInt(pagesHead, 'Count') === 3, pagesHead.slice(0, 80))

  const kids = /\/Kids \[ ([^\]]*) \]/.exec(readAscii(out.bytes, p.objects[2].offset, p.objects[2].offset + 200))
  ok('Kids 里有 3 个页对象引用', kids && kids[1].trim().split(/\s+0 R\s*/).filter(Boolean).length === 3, kids && kids[1])
}

/* ------------------------------ 3. 图像流逐字节一致 ------------------------------ */
console.log('\n3) 图像流：不重编码，字节必须与原 JPG 完全一样')
{
  const src = fakeJpeg(750, 1000, 3, { body: [11, 22, 33, 44, 55, 66, 77] })
  const out = pdf.build([{ data: src }])
  const p = parsePdf(out.bytes)

  // 3 = page, 4 = contents, 5 = image
  const imgHead = readAscii(out.bytes, p.objects[5].offset, p.objects[5].offset + 220)
  ok('图像对象是 DCTDecode（不做二次压缩）', /\/Filter \/DCTDecode/.test(imgHead), imgHead.slice(0, 120))
  ok('图像 /Length = 源 JPG 长度', dictInt(imgHead, 'Length') === src.length, {
    pdf: dictInt(imgHead, 'Length'),
    src: src.length
  })
  ok('/Width /Height 取的是像素尺寸', dictInt(imgHead, 'Width') === 750 && dictInt(imgHead, 'Height') === 1000, imgHead)

  const streamAt = indexOf(out.bytes, 'stream\n', p.objects[5].offset) + 'stream\n'.length
  const slice = out.bytes.subarray(streamAt, streamAt + src.length)
  ok('流里的字节与源 JPG 逐字节相同', Array.from(slice).join(',') === Array.from(src).join(','))

  const contHead = readAscii(out.bytes, p.objects[4].offset, p.objects[4].offset + 80)
  const contLen = dictInt(contHead, 'Length')
  const contAt = indexOf(out.bytes, 'stream\n', p.objects[4].offset) + 'stream\n'.length
  ok('内容流 /Length 与真实长度一致',
    readAscii(out.bytes, contAt + contLen, contAt + contLen + 9) === 'endstream',
    { len: contLen, tail: readAscii(out.bytes, contAt + contLen, contAt + contLen + 10) })
  ok('内容流把图铺满整页（q … cm /Im0 Do Q）',
    /\/Im0 Do/.test(readAscii(out.bytes, contAt, contAt + contLen)),
    readAscii(out.bytes, contAt, contAt + contLen))
}

/* ------------------------------ 4. 页面尺寸 ------------------------------ */
console.log('\n4) 页面尺寸：固定页宽，页高按图的比例算')
{
  const out = pdf.build([
    { data: fakeJpeg(750, 1000, 3) },
    { data: fakeJpeg(750, 2044, 3) }
  ])
  ok('页宽统一 595.28pt', out.sizes[0].w === 595.28 && out.sizes[1].w === 595.28, out.sizes)
  ok('1000 高的页 → 793.71pt（750:1000 的比例）', Math.abs(out.sizes[0].h - 793.71) < 0.02, out.sizes[0])
  ok('2044 高的长页 → 1622.34pt', Math.abs(out.sizes[1].h - 1622.34) < 0.02, out.sizes[1])

  const p = parsePdf(out.bytes)
  const box = /\/MediaBox \[ 0 0 ([\d.]+) ([\d.]+) \]/.exec(readAscii(out.bytes, p.objects[3].offset, p.objects[3].offset + 200))
  ok('MediaBox 写的是同一组数', box && box[1] === '595.28' && box[2] === '793.71', box && box.slice(1))

  const tiny = pdf.build([{ data: fakeJpeg(750, 10, 3) }])
  ok('极扁的图不低于最小页高', tiny.sizes[0].h >= pdf.MIN_PT_H, tiny.sizes[0])
}

/* ------------------------------ 5. 坏输入 ------------------------------ */
console.log('\n5) 坏输入：宁可少一页，也不产出打不开的文件')
{
  ok('一页都没有时返回 null', pdf.build([]) === null)
  ok('全是坏图时返回 null', pdf.build([{ data: Uint8Array.from([1, 2, 3]) }]) === null)
  ok('缺 data 的项被跳过', pdf.build([{}, { data: null }]) === null)

  const mixed = pdf.build([
    { data: Uint8Array.from([0, 1, 2, 3]) },
    { data: fakeJpeg(750, 620, 3) },
    { data: null }
  ])
  ok('好坏混在一起时只留好的那一页', mixed && mixed.pageCount === 1, mixed && mixed.pageCount)
}

/* ------------------------------ 6. base64 与文件名 ------------------------------ */
console.log('\n6) 从文件读回来的字节')
{
  const src = fakeJpeg(750, 620, 3, { body: [4, 5, 6] })
  let b64 = ''
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let i = 0; i < src.length; i += 3) {
    const n = (src[i] << 16) | ((src[i + 1] || 0) << 8) | (src[i + 2] || 0)
    b64 += chars[(n >> 18) & 63] + chars[(n >> 12) & 63]
    b64 += i + 1 < src.length ? chars[(n >> 6) & 63] : '='
    b64 += i + 2 < src.length ? chars[n & 63] : '='
  }
  const back = pdf.fromBase64(b64)
  ok('base64 解回来的字节与原文一致', Array.from(back).join(',') === Array.from(src).join(','))

  const sv = pdf.stamp(Date.UTC(2026, 10, 30, 12, 5))
  ok('时间戳是 YYYYMMDD-HHmm', /^\d{8}-\d{4}$/.test(sv), sv)
}

console.log('')
if (fails.length) {
  console.log(fails.length + ' 条失败：')
  fails.forEach(f => console.log('  - ' + f))
  process.exit(1)
}
console.log(pass + ' passed, 0 failed')
