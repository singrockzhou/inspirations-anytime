const store = require('../../utils/store')
const collage = require('../../utils/collage')
const poster = require('../../utils/poster')
const palette = require('../../utils/palette')
const deco = require('../../utils/deco')
const edition = require('../../utils/edition')
const dialog = require('../../utils/dialog')
const i18n = require('../../utils/i18n')

Page({
  data: {
    t: {},
    items: [],
    picked: [],
    count: 0,
    imgPath: '',
    busy: false,
    note: '',
    /** 当前能选几张：免费 4、创作包 9。不是"能不能用"，是"用到哪" */
    max: collage.FREE_MAX,
    /** 已经选满：剩下的格子变淡，别让人一张张点过去才知道到顶了 */
    full: false,
    licensed: false,
    palDot: '',
    title: '',
    titleLen: 0,
    titleMax: deco.TITLE_MAX
  },

  onLoad() {
    const saved = deco.getTitle()
    this.draft = saved
    // 拼贴本身对所有人生效，权益只决定上限，没有"整页锁住"这回事
    const licensed = edition.can('compose')
    // 免费用户固定暖纸：palette.saved() 是本地存储，体验期存过的色板不该跟着走
    const palId = licensed ? palette.saved() : 'warm'
    this.setData({
      t: i18n.pack('collage'),
      licensed: licensed,
      max: collage.maxFor(licensed),
      title: saved,
      titleLen: saved.length
    })
    i18n.title('collage:nav')
    this.picked = []
    this.setData({ palDot: palette.get(palId).accent })
  },

  onReady() {
    this.refresh()
  },

  /**
   * 只列带照片的记录：拼贴的素材只能是照片，文字和语音放进来没有可画的东西。
   * 一条记录里有多张图时只取第一张——拼贴是"一图一格"，同一组九张会让格子失衡。
   */
  refresh() {
    const items = []
    store.list().forEach(r => {
      if (!r || r.type !== 'photo') return
      const paths = poster.pathsOf(r)
      if (!paths.length) return
      items.push({ id: r.id, thumb: paths[0], n: paths.length, at: 0 })
    })
    this.setData({ items: this.decorate(items) })
  },

  /** 给每个格子标上"第几张"：拼贴的顺序影响版面，用户得看得见自己选了几张 */
  decorate(items) {
    const picked = this.picked || []
    return (items || []).map(it => Object.assign({}, it, { at: picked.indexOf(it.id) + 1 }))
  },

  onToggle(e) {
    const id = e.currentTarget.dataset.id
    const at = this.picked.indexOf(id)
    if (at >= 0) {
      this.picked.splice(at, 1)
    } else {
      const max = this.data.max || collage.FREE_MAX
      if (this.picked.length >= max) {
        // 卡在 4 张的是免费用户，得告诉他"为什么停在这里"和"怎么解开"，
        // 只说"最多 4 张"会让人以为这是产品的极限
        this.setData({
          note: this.data.licensed
            ? i18n.t('collage:over', { m: max })
            : i18n.t('collage:over_free', { free: max, full: collage.MAX_IMAGES })
        })
        return
      }
      this.picked.push(id)
    }
    const note = this.picked.length && this.picked.length < collage.MIN_IMAGES ? i18n.t('collage:need') : ''
    this.setData({
      items: this.decorate(this.data.items),
      picked: this.picked.slice(),
      count: this.picked.length,
      full: this.picked.length >= (this.data.max || collage.FREE_MAX),
      note: note
    })
    this.schedule()
  },

  onClear() {
    this.picked = []
    this.setData({
      picked: [],
      count: 0,
      full: false,
      note: '',
      imgPath: '',
      items: this.decorate(this.data.items)
    })
  },

  /** 连点几张时不要每张都重排一次；停手 260ms 再画 */
  schedule() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.render(), 260)
  },

  ensureView() {
    if (this.view) return Promise.resolve(this.view)
    return new Promise((resolve, reject) => {
      wx.createSelectorQuery()
        .in(this)
        .select('#collage')
        .fields({ node: true, size: true })
        .exec(res => {
          const node = res && res[0] && res[0].node
          if (!node) {
            reject(new Error('no canvas'))
            return
          }
          this.view = { canvas: node, ctx: node.getContext('2d') }
          // 码只加载一次。失败也不拦着出图——页脚少一个角，总比整张拼贴不出来好
          poster
            .loadCode(node)
            .then(img => {
              this.codeImage = img
            })
            .catch(() => {})
            .then(() => resolve(this.view))
        })
    })
  },

  render() {
    if (this.picked.length < collage.MIN_IMAGES) {
      this.setData({ imgPath: '', note: this.picked.length ? i18n.t('collage:need') : '' })
      return Promise.resolve()
    }
    clearTimeout(this.renderTimer)
    this.setData({ busy: true })

    const paths = this.picked.map(id => {
      const rec = store.get(id)
      const list = rec ? poster.pathsOf(rec) : []
      return list[0] || ''
    })

    return this.ensureView()
      .then(view => this.loadImagesOnce(view, paths).then(imgs => ({ view: view, imgs: imgs })))
      .then(r => {
        const canvas = r.view.canvas
        const ctx = r.view.ctx
        canvas.width = collage.W
        canvas.height = collage.H
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        collage.paint(ctx, r.imgs, {
          // 免费用户不给读本地存过的色板，否则体验期留下的选择会变成永久权益
          palette: palette.get(this.data.licensed ? palette.saved() : 'warm'),
          sign: this.data.licensed ? deco.getSign() : '',
          // 用 draft 而不是 data.title：打字过程中 data 里还是上一次落库的值
          title: this.draft === undefined ? this.data.title : this.draft,
          codeImage: this.codeImage,
          now: Date.now()
        })
        return new Promise(resolve => setTimeout(resolve, 60))
      })
      .then(() => this.exportTemp())
      .then(path => this.setData({ busy: false, imgPath: path }))
      .catch(err => {
        console.warn('[collage] 生成失败', err)
        this.setData({ busy: false, note: i18n.t('collage:fail') })
      })
  },

  /**
   * 改标题要重画，但选中的图没变，没必要把 9 张照片再从磁盘读一遍。
   * 读图是整条链路里最慢的一环（单张 30–80ms），敲字时每 600ms 重读一次会明显卡。
   */
  loadImagesOnce(view, paths) {
    const key = paths.join('|')
    if (this.imgKey === key && this.imgs) return Promise.resolve(this.imgs)
    return poster.loadImages(view.canvas, paths).then(imgs => {
      this.imgKey = key
      this.imgs = imgs
      return imgs
    })
  },

  /**
   * 打字时只更新计数、不把输入值写回 data。
   * input 的 value 一旦跟着 setData 反复重设，光标会被推回行尾，
   * 中文输入法还容易打断组字。输入值先放 this.draft，落库时才写 data。
   */
  onTitleInput(e) {
    const v = e.detail.value || ''
    this.draft = v
    this.setData({ titleLen: v.length })
    clearTimeout(this.titleTimer)
    this.titleTimer = setTimeout(() => this.render(), 600)
  },

  onTitleBlur(e) {
    clearTimeout(this.titleTimer)
    const saved = deco.setTitle(e.detail.value)
    this.draft = saved
    this.setData({ title: saved, titleLen: saved.length })
    // 净化可能改了内容（去掉换行、截到 20 字），画出来的得跟框里一致
    if (saved !== (e.detail.value || '')) this.render()
  },

  exportTemp() {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas: this.view.canvas,
        x: 0,
        y: 0,
        width: collage.W,
        height: collage.H,
        destWidth: collage.W,
        destHeight: collage.H,
        fileType: 'jpg',
        quality: 0.92,
        success: res => resolve(res.tempFilePath),
        fail: err => reject(err || new Error('canvasToTempFilePath failed'))
      })
    })
  },

  onSave() {
    const path = this.data.imgPath
    if (!path) return
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => this.toast(i18n.t('collage:saved')),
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
        this.toast(i18n.t('collage:save_fail'))
      }
    })
  },

  onShare() {
    const path = this.data.imgPath
    if (!path) return
    if (typeof wx.showShareImageMenu !== 'function') {
      this.toast(i18n.t('collage:save_fail'))
      return
    }
    wx.showShareImageMenu({
      path: path,
      fail: err => {
        const msg = String((err && err.errMsg) || '')
        if (msg.indexOf('cancel') >= 0) return
        this.toast(i18n.t('collage:save_fail'))
      }
    })
  },

  toast(message) {
    if (!message) return
    wx.showToast({ title: message, icon: 'none' })
  }
})
