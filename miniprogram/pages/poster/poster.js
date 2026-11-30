const store = require('../../utils/store')
const poster = require('../../utils/poster')
const palette = require('../../utils/palette')
const sticker = require('../../utils/sticker')
const deco = require('../../utils/deco')
const edition = require('../../utils/edition')
const dialog = require('../../utils/dialog')
const i18n = require('../../utils/i18n')

/**
 * 默认落点（归一化中心点）。刻意选在左右两侧的缝里：
 * 顶部角标、日期、正文、页脚都占着横向空间，任何"居中"的默认位置都会压住字。
 * 用户拖一次就到位，默认位置只需要"看起来不碍事"。
 */
const SLOTS = [
  [0.09, 0.07],
  [0.91, 0.07],
  [0.09, 0.86],
  [0.91, 0.86],
  [0.07, 0.46],
  [0.93, 0.46]
]

/** 旋转档位，按顺序循环 */
const ROTS = [-15, -8, 0, 8, 15]

Page({
  data: {
    ready: false,
    busy: false,
    error: '',
    imgPath: '',
    basePath: '',
    cssH: 520,
    toastText: '',
    t: {},
    palettes: [],
    paletteId: '',
    palDot: '',
    sign: '',
    signMax: deco.SIGN_MAX,
    chips: [],
    stickers: [],
    editing: false,
    selected: -1,
    sheet: '',
    canCreate: true
  },

  onLoad(query) {
    this.id = (query && query.id) || ''
    this.placedRaw = []
    this.srcCache = {}
    this.mvPos = {}
    this.canPalette = edition.can('palette')

    const t = Object.assign({}, i18n.pack('poster'), i18n.pack('create'))
    const palettes = palette.list().map(p => ({
      id: p.id,
      name: i18n.t(p.name),
      dot: p.accent,
      bg: p.bg,
      line: p.line
    }))
    const chips = sticker.list().map(s => ({ id: s.id, name: i18n.t(s.name) }))
    const palId = palette.saved()

    this.setData({
      t: t,
      palettes: palettes,
      chips: chips,
      paletteId: palId,
      palDot: palette.get(palId).accent,
      sign: deco.getSign(),
      canCreate: this.canPalette
    })
    i18n.title('nav:poster')
  },

  onReady() {
    this.build()
  },

  onUnload() {
    clearTimeout(this.signTimer)
    clearTimeout(this.moveTimer)
    clearTimeout(this.toastTimer)
  },

  /* ------------------------------ 首次渲染 ------------------------------ */

  /**
   * 三步：拿 canvas 节点 → 量高 → 按真实高度重建上下文再画。
   * 顺序不能反：canvas 2d 每次改 width/height 都会把上下文状态清掉。
   */
  build() {
    const rec = store.get(this.id)
    if (!rec) {
      this.setData({ error: i18n.t('poster:err_gone') })
      return
    }
    this.record = rec

    wx.createSelectorQuery()
      .in(this)
      .select('#poster')
      .fields({ node: true, size: true })
      .exec(res => {
        const node = res && res[0] && res[0].node
        if (!node) {
          this.setData({ error: i18n.t('poster:err_canvas') })
          return
        }

        // 导出时必须把这个节点回传给 canvasToTempFilePath，否则 2d 画布取不到
        const canvas = node
        this.canvasNode = canvas
        this.ctx = canvas.getContext('2d')
        const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        this.baseDpr = Math.min((info && info.pixelRatio) || 2, 3)
        // 画布 CSS 宽是 750rpx = 屏宽，贴纸拖动用的是屏幕 px，所以换算基准取屏宽
        this.cw = (info && info.windowWidth) || 375

        const srcs = rec.type === 'photo' ? poster.pathsOf(rec) : []
        Promise.all([
          poster.loadImages(canvas, srcs),
          poster.loadBrand(canvas),
          poster.loadCode(canvas)
        ])
          .then(r => {
            const images = r[0]
            const brandImage = r[1]
            const codeImage = r[2]
            this.images = images
            this.brandImage = brandImage
            this.codeImage = codeImage

            // 先在 1 倍下量高：measureText 不受 transform 影响，量高与倍率无关
            canvas.width = poster.WIDTH
            canvas.height = 1600
            this.ctx.setTransform(1, 0, 0, 1, 0, 0)
            this.layout = poster.measure(this.ctx, rec, { images: images, codeImage: codeImage })
            this.H = this.layout.height
            this.dpr = poster.fitDpr(this.H, this.baseDpr)
            this.ch = (this.H * this.cw) / poster.WIDTH

            this.placedRaw = deco.getStickers(this.id)
            this.setData({ cssH: Math.round(this.H) })
            return this.render(true)
          })
          .then(path => this.setData({ ready: true, imgPath: path }))
          .catch(err => {
            console.warn('[poster] 渲染失败', err)
            this.setData({ error: i18n.t('poster:err_fail') })
          })
      })
  },

  paletteObj() {
    return palette.get(this.data.paletteId)
  },

  /**
   * 画一遍并导出成临时图。
   * @param {boolean} withStickers true = 把贴纸烘进图里（浏览态），
   *        false = 只画底图（摆放态，贴纸由 movable-view 浮在上面）
   * @returns {Promise<string>}
   */
  render(withStickers) {
    const canvas = this.canvasNode
    const ctx = this.ctx
    const H = this.H
    const dpr = this.dpr
    const images = this.images
    const brandImage = this.brandImage
    const codeImage = this.codeImage

    canvas.width = Math.round(poster.WIDTH * dpr)
    canvas.height = Math.round(H * dpr)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.scale(dpr, dpr)

    poster.paint(ctx, this.record, this.layout, {
      images: images,
      brandImage: brandImage,
      codeImage: codeImage,
      palette: this.paletteObj(),
      sign: deco.cleanSign(this.data.sign),
      stickers: withStickers ? this.placedRaw : null
    })

    // 部分机型绘制是异步落盘的，给一帧再导出
    return new Promise(resolve => setTimeout(resolve, 60)).then(() => this.exportTemp(H, dpr))
  },

  exportTemp(H, dpr) {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas: this.canvasNode || undefined,
        x: 0,
        y: 0,
        width: poster.WIDTH,
        height: H,
        destWidth: Math.round(poster.WIDTH * dpr),
        destHeight: Math.round(H * dpr),
        fileType: 'jpg',
        quality: 0.92,
        success: res => resolve(res.tempFilePath),
        fail: err => reject(err || new Error('canvasToTempFilePath failed'))
      })
    })
  },

  /** 改了配色或署名后重画。摆放态只重画底图，浏览态连贴纸一起烘 */
  refresh() {
    if (!this.canvasNode) return
    this.setData({ busy: true })
    this.render(!this.data.editing)
      .then(path => {
        if (this.data.editing) this.setData({ busy: false, basePath: path })
        else this.setData({ busy: false, imgPath: path })
      })
      .catch(err => {
        console.warn('[poster] 重画失败', err)
        this.setData({ busy: false, toastText: i18n.t('poster:err_fail') })
      })
  },

  /* ------------------------------ 贴纸：生成小图 ------------------------------ */

  /**
   * 贴纸在摆放态是 <image>，所以要先把矢量贴纸渲染成一张临时 PNG。
   * 一次 240×240，够 150rpx 的显示尺寸；按 id 缓存，换记录不用重画。
   * 副作用：会改掉主画布的尺寸，所以调用方必须在"底图已经导出成文件"之后调。
   */
  makeStickerSrc(id) {
    if (this.srcCache[id]) return Promise.resolve(this.srcCache[id])
    const canvas = this.canvasNode
    const ctx = this.ctx
    if (!canvas) return Promise.resolve('')
    const size = 240
    canvas.width = size
    canvas.height = size
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, size, size)
    sticker.paint(ctx, id, size / 2, size / 2, size * 0.84, this.paletteObj(), 0)

    return new Promise(resolve => {
      wx.canvasToTempFilePath({
        canvas: canvas,
        x: 0,
        y: 0,
        width: size,
        height: size,
        destWidth: size,
        destHeight: size,
        fileType: 'png',
        success: res => {
          this.srcCache[id] = res.tempFilePath
          resolve(res.tempFilePath)
        },
        fail: () => resolve('')
      })
    })
  },

  ensureStickerSrcs() {
    const ids = []
    this.placedRaw.forEach(p => {
      if (!this.srcCache[p.id] && ids.indexOf(p.id) < 0) ids.push(p.id)
    })
    // 串行生成：同时开 6 个 canvasToTempFilePath 在低端机上会互相踩画布
    return ids.reduce((chain, id) => chain.then(() => this.makeStickerSrc(id)), Promise.resolve())
  },

  /* ------------------------------ 贴纸：视图模型 ------------------------------ */

  /** 归一化坐标 → 摆放态用的屏幕坐标（movable-view 只认 px） */
  toView(list) {
    const cw = this.cw
    const ch = this.ch
    return (list || []).map((p, i) => {
      const pw = (sticker.BASE * p.s * cw) / poster.WIDTH
      return {
        k: p.id + '#' + i + '#' + Math.round(p.x * 1000) + '#' + Math.round(p.y * 1000),
        id: p.id,
        x: p.x,
        y: p.y,
        s: p.s,
        r: p.r,
        px: p.x * cw - pw / 2,
        py: p.y * ch - pw / 2,
        pw: pw,
        src: this.srcCache[p.id] || ''
      }
    })
  },

  persist() {
    this.placedRaw = deco.setStickers(this.id, this.placedRaw)
    this.setData({ stickers: this.toView(this.placedRaw) })
  },

  /* ------------------------------ 交互：面板 ------------------------------ */

  onSheet(e) {
    const name = e.currentTarget.dataset.name
    if (this.data.busy) return
    if (name === 'sticker') {
      if (this.data.editing) {
        this.setData({ sheet: 'sticker' })
        return
      }
      this.enterEdit()
      return
    }
    // 从摆放态切到别的面板：先收尾（把贴纸烘进图里），再开面板。
    // 顺序不能反，否则收尾时写回的 sheet:'' 会把刚打开的面板关掉。
    if (this.data.editing) {
      this.exitEdit().then(() => this.setData({ sheet: name }))
      return
    }
    this.setData({ sheet: this.data.sheet === name ? '' : name })
  },

  onCloseSheet() {
    if (this.data.editing) {
      this.exitEdit()
      return
    }
    this.setData({ sheet: '' })
  },

  onPalette(e) {
    if (!this.data.canCreate) {
      this.toast(i18n.t('create:locked'))
      return
    }
    const id = e.currentTarget.dataset.id
    if (!palette.exists(id) || id === this.data.paletteId) return
    palette.save(id)
    this.setData({ paletteId: id, palDot: palette.get(id).accent })
    this.refresh()
  },

  onSignInput(e) {
    const raw = e.detail.value
    this.setData({ sign: raw })
    clearTimeout(this.signTimer)
    this.signTimer = setTimeout(() => {
      const saved = deco.setSign(raw)
      if (saved !== raw) this.setData({ sign: saved })
      this.refresh()
    }, 520)
  },

  onSignBlur() {
    clearTimeout(this.signTimer)
    const saved = deco.setSign(this.data.sign)
    if (saved !== this.data.sign) this.setData({ sign: saved })
    this.refresh()
  },

  /* ------------------------------ 交互：贴纸 ------------------------------ */

  enterEdit() {
    if (!this.data.canCreate) {
      this.toast(i18n.t('create:locked'))
      return
    }
    this.setData({ sheet: 'sticker', busy: true })
    // 底图先出文件，再生成贴纸小图（后者会改掉画布尺寸）
    this.render(false)
      .then(base => this.ensureStickerSrcs().then(() => base))
      .then(base => {
        this.setData({
          editing: true,
          basePath: base,
          busy: false,
          selected: this.placedRaw.length ? 0 : -1,
          stickers: this.toView(this.placedRaw)
        })
      })
      .catch(err => {
        console.warn('[poster] 进入摆放失败', err)
        this.setData({ busy: false, sheet: '' })
        this.toast(i18n.t('poster:err_fail'))
      })
  },

  exitEdit() {
    if (!this.data.editing) return Promise.resolve()
    this.setData({ busy: true })
    return this.render(true)
      .then(path => {
        this.setData({ editing: false, busy: false, selected: -1, sheet: '', imgPath: path })
      })
      .catch(() => {
        this.setData({ editing: false, busy: false, selected: -1 })
      })
  },

  onDoneEdit() {
    this.exitEdit()
  },

  onAddSticker(e) {
    const id = e.currentTarget.dataset.id
    if (!sticker.exists(id)) return
    if (this.placedRaw.length >= sticker.MAX) {
      this.toast(i18n.t('create:st_full', { n: sticker.MAX }))
      return
    }
    const slot = SLOTS[this.placedRaw.length % SLOTS.length]
    this.placedRaw.push({ id: id, x: slot[0], y: slot[1], s: 1, r: 0 })
    deco.setStickers(this.id, this.placedRaw)
    this.ensureStickerSrcs().then(() => {
      this.setData({
        stickers: this.toView(this.placedRaw),
        selected: this.placedRaw.length - 1
      })
    })
  },

  onPickSticker(e) {
    this.setData({ selected: Number(e.currentTarget.dataset.i) })
  },

  onMove(e) {
    const d = e.detail || {}
    if (d.source !== 'touch') return
    const i = Number(e.currentTarget.dataset.i)
    this.mvPos[i] = { x: d.x, y: d.y }
    // 兜底：有些机型 movable-view 的 touchend 不冒泡到页面，
    // 停手 400ms 自动落库，位置不会白拖
    clearTimeout(this.moveTimer)
    this.moveTimer = setTimeout(() => this.commit(i), 400)
  },

  /** 拖动期间不 setData（会导致回弹抖动），落库只在停手时做一次 */
  onMoveEnd(e) {
    clearTimeout(this.moveTimer)
    this.commit(Number(e.currentTarget.dataset.i))
  },

  commit(i) {
    const pos = this.mvPos[i]
    delete this.mvPos[i]
    const item = this.placedRaw[i]
    if (!pos || !item) return
    const pw = (sticker.BASE * item.s * this.cw) / poster.WIDTH
    item.x = Math.min(1, Math.max(0, (pos.x + pw / 2) / this.cw))
    item.y = Math.min(1, Math.max(0, (pos.y + pw / 2) / this.ch))
    this.persist()
  },

  onResize(e) {
    const i = this.data.selected
    const item = this.placedRaw[i]
    if (!item) return
    const dir = Number(e.currentTarget.dataset.d) > 0 ? 1 : -1
    const idx = sticker.SCALES.indexOf(item.s)
    const next = Math.min(sticker.SCALES.length - 1, Math.max(0, idx + dir))
    if (next === idx) return
    item.s = sticker.SCALES[next]
    this.persist()
  },

  onRotate() {
    const item = this.placedRaw[this.data.selected]
    if (!item) return
    // 找到当前角度在档位里的位置，取下一档；不在档位里就从 0 开始
    const at = ROTS.indexOf(item.r)
    item.r = ROTS[(at + 1) % ROTS.length]
    this.persist()
  },

  onRemoveSticker() {
    const i = this.data.selected
    if (i < 0 || !this.placedRaw[i]) return
    this.placedRaw.splice(i, 1)
    this.setData({ selected: this.placedRaw.length ? Math.max(0, i - 1) : -1 })
    this.persist()
  },

  onClearStickers() {
    this.placedRaw = []
    this.setData({ selected: -1 })
    this.persist()
  },

  /* ------------------------------ 保存 / 分享 ------------------------------ */

  onSave() {
    if (this.data.busy) return
    const go = this.data.editing ? this.exitEdit().then(() => this.data.imgPath) : Promise.resolve(this.data.imgPath)
    go.then(path => {
      if (!path) return
      wx.saveImageToPhotosAlbum({
        filePath: path,
        success: () => this.toast(i18n.t('poster:toast_saved')),
        fail: err => {
          const msg = String((err && err.errMsg) || '')
          if (msg.indexOf('cancel') >= 0) return
          if (msg.indexOf('auth') >= 0 || msg.indexOf('deny') >= 0) {
            dialog
              .confirm({
                title: i18n.t('poster:perm_title'),
                text: i18n.t('poster:perm_text'),
                confirmText: i18n.t('poster:perm_go')
              })
              .then(r => {
                if (r.confirmed) wx.openSetting({})
              })
            return
          }
          this.toast(i18n.t('poster:toast_save_fail'))
        }
      })
    })
  },

  onShareImage() {
    if (this.data.busy) return
    const go = this.data.editing ? this.exitEdit().then(() => this.data.imgPath) : Promise.resolve(this.data.imgPath)
    go.then(path => {
      if (!path) return
      if (typeof wx.showShareImageMenu !== 'function') {
        this.toast(i18n.t('poster:toast_share_unsupported'))
        return
      }
      wx.showShareImageMenu({
        path: path,
        fail: err => {
          const msg = String((err && err.errMsg) || '')
          if (msg.indexOf('cancel') >= 0) return
          this.toast(i18n.t('poster:toast_share_fail'))
        }
      })
    })
  },

  onCopy() {
    const rec = this.record
    const text = (rec && rec.content) || ''
    if (!text) {
      this.toast(i18n.t('poster:toast_no_text'))
      return
    }
    wx.setClipboardData({ data: text, success: () => this.toast(i18n.t('common:copy_ok')) })
  },

  toast(message) {
    if (!message) return
    clearTimeout(this.toastTimer)
    this.setData({ toastText: message })
    this.toastTimer = setTimeout(() => this.setData({ toastText: '' }), 1600)
  }
})
