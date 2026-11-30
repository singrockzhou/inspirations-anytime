/**
 * 六套主题色板（成图 / 成册 / 拼贴共用）
 *
 * 为什么集中在一处：`poster.paint` 里原来那 14 处 COLOR.xxx 是写死的暖纸色，
 * 一旦「单张成图」和「成册」各留一份，就会出现"单张是暖白、成册是另一种暖白"。
 * 这里只放数据，不放绘制逻辑——绘制永远由调用方把 palette 传进去，
 * 不用模块级"当前色板"变量（并发绘制两页时会串色）。
 *
 * 字段含义：
 *   bg       页面底色
 *   paper    相纸 / 白卡（照片外框、小程序码底）
 *   ink      正文
 *   ink2     次要文字（日期、标签、品牌行）
 *   muted    更弱的说明字（扫码第三行、slogan）
 *   accent   强调色（类型角标文字、目录序号、贴纸主色）
 *   accentBg 强调色底（类型角标底、贴纸副色）
 *   line     分隔线
 *   tag      标签胶囊底 / 图片占位
 *   glow     顶部暖晕起始色（渐变到 bg 透明）
 *   shadow   相纸投影（rgba）
 *   soft     目录行之间那条更浅的分隔线（rgba）
 *
 * 名称存 i18n 键，不存文案：色板在英文界面下也得叫英文名。
 */

const KEY = 'poster.palette.v1'

const LIST = [
  {
    id: 'warm',
    name: 'create:palette_warm',
    bg: '#FBF8F3',
    paper: '#FFFFFF',
    ink: '#2C2723',
    ink2: '#8B8178',
    muted: '#A79B8C',
    accent: '#C4713F',
    accentBg: '#F8ECE0',
    line: '#EFE5D8',
    tag: '#F3EDE3',
    glow: '#F7EDE2',
    shadow: 'rgba(44,39,35,0.14)',
    soft: 'rgba(239,229,216,0.7)'
  },
  {
    id: 'ink',
    name: 'create:palette_ink',
    bg: '#F5F4F1',
    paper: '#FFFFFF',
    ink: '#1F1F1E',
    ink2: '#79736B',
    muted: '#A39C93',
    accent: '#4A5560',
    accentBg: '#E7E9EC',
    line: '#E3DFD8',
    tag: '#EDEAE4',
    glow: '#E9E6E0',
    shadow: 'rgba(31,31,30,0.14)',
    soft: 'rgba(227,223,216,0.75)'
  },
  {
    id: 'mint',
    name: 'create:palette_mint',
    bg: '#F3F7F3',
    paper: '#FFFFFF',
    ink: '#22302A',
    ink2: '#75877C',
    muted: '#9CAB9F',
    accent: '#4B7A5F',
    accentBg: '#E3EFE7',
    line: '#DDE7DE',
    tag: '#E9F1EA',
    glow: '#E2EEE5',
    shadow: 'rgba(34,48,42,0.14)',
    soft: 'rgba(221,231,222,0.75)'
  },
  {
    id: 'sea',
    name: 'create:palette_sea',
    bg: '#F2F6F9',
    paper: '#FFFFFF',
    ink: '#1E2A33',
    ink2: '#71838F',
    muted: '#9AAAB5',
    accent: '#3A6E9B',
    accentBg: '#E2EDF6',
    line: '#DCE4EB',
    tag: '#E7EFF5',
    glow: '#E1ECF4',
    shadow: 'rgba(30,42,51,0.14)',
    soft: 'rgba(220,228,235,0.75)'
  },
  {
    id: 'rose',
    name: 'create:palette_rose',
    bg: '#FBF4F5',
    paper: '#FFFFFF',
    ink: '#332629',
    ink2: '#8B767B',
    muted: '#A89194',
    accent: '#AE5468',
    accentBg: '#F7E7EB',
    line: '#F0DEE2',
    tag: '#F5E8EA',
    glow: '#F6E6EA',
    shadow: 'rgba(51,38,41,0.13)',
    soft: 'rgba(240,222,226,0.75)'
  },
  {
    id: 'night',
    name: 'create:palette_night',
    bg: '#1E1C1A',
    paper: '#2A2724',
    ink: '#F1EBE3',
    ink2: '#A79E93',
    muted: '#8A8076',
    accent: '#E0A15F',
    accentBg: '#3A3129',
    line: '#3B3530',
    tag: '#2F2A26',
    glow: '#332C25',
    shadow: 'rgba(0,0,0,0.45)',
    soft: 'rgba(59,53,48,0.8)'
  }
]

const DEFAULT = 'warm'

function list() {
  return LIST.filter(p => p)
}

/** 未知 id 一律回退默认：存了个旧 id 也不至于把图打成白底 */
function get(id) {
  for (let i = 0; i < LIST.length; i++) {
    if (LIST[i].id === id) return LIST[i]
  }
  return LIST[0]
}

function exists(id) {
  return LIST.some(p => p.id === id)
}

function saved() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return DEFAULT
    const v = wx.getStorageSync(KEY)
    return exists(v) ? v : DEFAULT
  } catch (e) {
    return DEFAULT
  }
}

function save(id) {
  if (!exists(id)) return false
  try {
    if (typeof wx === 'undefined' || !wx.setStorageSync) return false
    wx.setStorageSync(KEY, id)
    return true
  } catch (e) {
    return false
  }
}

module.exports = {
  KEY,
  LIST,
  DEFAULT,
  list,
  get,
  exists,
  saved,
  save
}
