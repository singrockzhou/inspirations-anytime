/**
 * 权益（license）：买断制，一次性，永久
 *
 * 为什么不是「订阅」的 entitlement：买断没有到期时间。硬把永久权益塞进
 * 「档位 + 到期 + 额度」的订阅骨架里，会长出「永久权益三天后过期」这种事。
 * 所以这里只有两个状态：有 license，或者没有。
 *
 * 一个必须说清的边界：**客户端验不了签**。
 * 真正的签名验证要用 AppKey（HmacSHA256），而 AppKey 只能放服务端。
 * 所以本地这份缓存只做形式校验（字段齐、签名位数组够长），
 * 作用是"提高伪造门槛"，不是"防伪"。
 * 真值来自服务端：进入订单页/我的页时会重新查一次，
 * 换设备、清缓存后本地缓存为空，一切以服务端回执为准。
 * 这也意味着：本地缓存被改成 licensed:true 但 sig 编不出来的话，can() 仍然是 false。
 *
 * 买断没有到期，所以不需要"离线宽限"——离线时凭缓存放行就是对的。
 */

const KEY = 'lic.v1'

/**
 * 体验期开关：支付链路（服务端 paySig / session_key）尚未接入，
 * 这一版把创作包能力全部放行，否则"功能做完了但谁都打不开"。
 *
 * 这是**一处必须被记住的临时状态**，不是设计：
 *   - 接入支付（T1/T2 完成、能真扣款）后，这一行改成 false；
 *   - `tools/edition.test.js` 有一条断言钉着它，改代码时测试会提醒；
 *   - 改之前先确认购买页与订单页已经在包里，否则用户没有解锁途径。
 */
const TRIAL = true

/** 首发只卖这一个道具；将来加道具时它的权益并入本 license，不要开第二个 KEY */
const PRODUCT = 'bundle_creator_pack'

/**
 * 权益位。新增能力往这里加，can() 自动生效，不要在页面里写 if (licensed)
 *
 * 注意 `compose` 的含义是"拼贴不受 4 张限制"，不是"能不能拼贴"：
 * 拼贴对所有人开放（它带码、最容易被转发，是免费用户能自己看到价值的地方），
 * 付费买到的是 5–9 格，不是"从不能用到能用"。
 */
const FEATURES = ['album', 'palette', 'sign', 'sticker', 'compose']

/** 运行期可改的放行状态，初值来自上面的 TRIAL */
let trial = TRIAL

/** 服务端回执的签名位数下限（hex 字符串）。HmacSHA256 是 64 位，留一半余量 */
const SIG_MIN = 32

function readRaw() {
  try {
    return wx.getStorageSync(KEY) || null
  } catch (e) {
    return null
  }
}

function isSig(raw) {
  return typeof raw === 'string' && raw.length >= SIG_MIN && /^[0-9a-fA-F]+$/.test(raw)
}

/**
 * 当前权益状态。任何字段不合法都按"没有"处理——
 * 宁可让买过的用户多走一次「恢复购买」，也不能让没买的蒙过去。
 */
function status() {
  const raw = readRaw()
  const licensed = !!(
    raw &&
    raw.licensed === true &&
    raw.productId === PRODUCT &&
    isSig(raw.sig)
  )
  return {
    licensed: licensed,
    productId: (raw && raw.productId) || '',
    at: (raw && raw.at) || 0,
    features: FEATURES.slice()
  }
}

function isLicensed() {
  return status().licensed
}

/**
 * 某个能力能不能用。未知能力一律 false——这样拼错名字只会"没解锁"，
 * 不会悄悄变成"免费放行"。
 */
function can(feature) {
  if (FEATURES.indexOf(feature) < 0) return false
  return status().licensed || trial
}

/** 只给测试与开发期用：关掉体验放行，验证真正的锁 */
function setTrial(on) {
  trial = !!on
}

/**
 * 写入服务端回执。只在「支付成功后的查单」或「恢复购买」时调用，
 * 调用方负责保证 sig 真的来自服务端。
 * @param {{productId:string, sig:string, at?:number, outTradeNo?:string}} receipt
 * @returns {boolean} 是否写入成功
 */
function grant(receipt) {
  const r = receipt || {}
  if (r.productId !== PRODUCT) return false
  if (!isSig(r.sig)) return false
  try {
    wx.setStorageSync(KEY, {
      v: 1,
      licensed: true,
      productId: PRODUCT,
      at: typeof r.at === 'number' ? r.at : Date.now(),
      outTradeNo: r.outTradeNo || '',
      sig: r.sig
    })
    return true
  } catch (e) {
    console.error('[edition] license write failed', e)
    return false
  }
}

/** 服务端说没有权益时清掉本地缓存（退款、换账号） */
function revoke() {
  try {
    wx.removeStorageSync(KEY)
    return true
  } catch (e) {
    return false
  }
}

module.exports = {
  KEY,
  PRODUCT,
  TRIAL,
  FEATURES,
  SIG_MIN,
  status,
  isLicensed,
  can,
  setTrial,
  grant,
  revoke
}
