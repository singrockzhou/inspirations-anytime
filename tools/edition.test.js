/**
 * 权益（license）门控
 * 用法：node tools/edition.test.js
 *
 * 这一块的失败方式特别难发现：它不报错，只是"该锁的没锁"。
 * 一个字段拼错、一个默认值写反，用户就能白拿付费功能，
 * 而界面上一切正常。所以这里逐条钉住"什么算有权益、什么不算"。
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

/* ---------------- 假存储 ---------------- */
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

const edition = require(path.join(B, 'utils/edition.js'))

const GOOD_SIG = 'a'.repeat(64)

console.log('\n1) 没买过：一切为 false')
// 体验期开关默认开着（支付未接入），先说清默认状态，再关掉它验证真正的锁
ok('TRIAL 默认是 true（支付接入前放行）', edition.TRIAL === true)
ok('体验期里 can() 放行', edition.can('palette') === true)
ok('体验期不改变 isLicensed（体验 ≠ 已购）', edition.isLicensed() === false)
edition.setTrial(false)

ok('isLicensed 为 false', edition.isLicensed() === false)
edition.FEATURES.forEach(f => ok('can(#' + f + ') 为 false', edition.can(f) === false))
ok('未知能力也 false', edition.can('nope') === false)
ok('status 里 licensed 为 false', edition.status().licensed === false)

console.log('\n2) 服务端回执写入后：全部放开')
ok('grant 返回 true', edition.grant({ productId: edition.PRODUCT, sig: GOOD_SIG, at: 1000 }) === true)
ok('isLicensed 为 true', edition.isLicensed() === true)
edition.FEATURES.forEach(f => ok('can(#' + f + ') 为 true', edition.can(f) === true))
ok('未知能力仍然 false', edition.can('nope') === false)
ok('at 按回执写入', edition.status().at === 1000)

console.log('\n3) 手改本地缓存骗不过去')
function fake(raw) {
  store[edition.KEY] = raw
}
fake({ licensed: true, productId: edition.PRODUCT })
ok('只写 licensed:true 且没有 sig → false', edition.isLicensed() === false)
fake({ licensed: true, productId: edition.PRODUCT, sig: 'short' })
ok('sig 太短 → false', edition.isLicensed() === false)
fake({ licensed: true, productId: edition.PRODUCT, sig: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' })
ok('sig 不是十六进制 → false', edition.isLicensed() === false)
fake({ licensed: 'true', productId: edition.PRODUCT, sig: GOOD_SIG })
ok('licensed 写成字符串 → false', edition.isLicensed() === false)
fake({ licensed: true, productId: 'other_product', sig: GOOD_SIG })
ok('道具 ID 对不上 → false', edition.isLicensed() === false)
fake({ licensed: true, productId: edition.PRODUCT, sig: GOOD_SIG })
ok('字段齐全 → true', edition.isLicensed() === true)
fake(null)
ok('缓存为 null → false', edition.isLicensed() === false)
fake('broken')
ok('缓存是字符串 → false', edition.isLicensed() === false)

console.log('\n4) grant 的入参校验')
ok('道具 ID 不对 → false', edition.grant({ productId: 'x', sig: GOOD_SIG }) === false)
ok('没 sig → false', edition.grant({ productId: edition.PRODUCT }) === false)
ok('空入参 → false', edition.grant() === false)
ok('被拒的 grant 不会写入缓存', edition.isLicensed() === false)

console.log('\n5) 退款 / 换账号：revoke')
edition.grant({ productId: edition.PRODUCT, sig: GOOD_SIG })
ok('写入成功', edition.isLicensed() === true)
edition.revoke()
ok('revoke 后为 false', edition.isLicensed() === false)

console.log('\n6) 常量与源码守卫')
ok('道具 ID 是 bundle_creator_pack', edition.PRODUCT === 'bundle_creator_pack')
ok('权益位含 album/palette/sign/sticker/compose', ['album', 'palette', 'sign', 'sticker', 'compose'].every(f => edition.FEATURES.indexOf(f) >= 0))
ok('签名下限 ≥32 位', edition.SIG_MIN >= 32)

const src = fs.readFileSync(path.join(B, 'utils/edition.js'), 'utf8')
ok('不发网络请求（真验签在服务端，本地只读缓存）', !/wx\.request|wx\.cloud/.test(src))
ok('注释里写清了"客户端验不了签"这条边界', src.indexOf('客户端验不了签') >= 0)

const meSrc = fs.readFileSync(path.join(B, 'pages/me/me.js'), 'utf8')
ok('我的页有成册入口', /onAlbum[\s\S]{0,80}\/pages\/album\/album/.test(meSrc))

const i18n = require(path.join(B, 'utils/i18n.js'))
ok('me:row_album 有中文', i18n.t('me:row_album') !== 'me:row_album')
ok('me:row_album_sub 有中文', i18n.t('me:row_album_sub') !== 'me:row_album_sub')

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
