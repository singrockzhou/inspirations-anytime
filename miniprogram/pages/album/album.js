const store = require('../../utils/store')
const album = require('../../utils/album')
const poster = require('../../utils/poster')
const palette = require('../../utils/palette')
const deco = require('../../utils/deco')
const edition = require('../../utils/edition')
const i18n = require('../../utils/i18n')
const dialog = require('../../utils/dialog')

Page({
  data: {
    t: {},
    scopes: [],
    scope: 'all',
    tag: '',
    tags: [],
    n: 0,
    total: 0,
    pageCount: 0,
    capped: false,
    countText: '',
    cappedText: '',
    licensed: false,
    // 离屏画布的 CSS 高度：每一页都不一样，导出前由 prepare 改成当前页的高度
    cvH: 1000,
    running: false,
    idle: true,
    pct: 0,
    progress: '',
    note: ''
  },

  onLoad() {
    const t = i18n.pack('album')
    this.setData({
      t: t,
      scopes: [
        { v: 'all', label: t.scope_all },
        { v: 'd30', label: t.scope_d30 },
        { v: 'd7', label: t.scope_d7 }
      ]
    })
    i18n.title('album:nav')
    this.stopped = false
    this.view = null
    this.codeImage = null
  },

  onShow() {
    this.refresh()
  },

  onUnload() {
    // 页面走了就别再往下存了：一次 40 张的循环不该在用户已经离开时继续
    this.stopped = true
  },

  refresh() {
    this.setData({ tags: store.tags().slice(0, 6), licensed: edition.isLicensed() })
    this.recount()
  },

  /** 每次改筛选条件都重算，让用户先看到"会导出几张"再决定按不按 */
  recount() {
    const picked = album.pick(store.list(), { scope: this.data.scope, tag: this.data.tag })
    const pages = album.buildPages(picked.list, { licensed: this.data.licensed })
    this.picked = picked
    const t = this.data.t
    this.setData({
      n: picked.list.length,
      total: picked.total,
      pageCount: pages.length,
      capped: picked.capped,
      countText: i18n.t('album:count', { n: picked.list.length, p: pages.length }),
      cappedText: picked.capped ? i18n.t('album:capped', { n: album.MAX_RECORDS }) : ''
    })
  },

  onScope(e) {
    if (this.data.running) return
    this.setData({ scope: e.currentTarget.dataset.v, tag: '' })
    this.recount()
  },

  onTag(e) {
    if (this.data.running) return
    this.setData({ tag: e.currentTarget.dataset.v || '' })
    this.recount()
  },

  /** 拿画布节点，只取一次；之后每页只是改 width/height */
  ensureView() {
    if (this.view) return Promise.resolve(this.view)
    return new Promise((resolve, reject) => {
      wx.createSelectorQuery()
        .in(this)
        .select('#album')
        .fields({ node: true, size: true })
        .exec(res => {
          const node = res && res[0] && res[0].node
          if (!node) {
            reject(new Error('no canvas'))
            return
          }
          const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
          this.baseDpr = Math.min((info && info.pixelRatio) || 2, 3)
          this.view = { canvas: node, ctx: node.getContext('2d') }
          // 码只在封面画，一次加载；加载失败不影响导出，封面只是少一个角
          poster.loadCode(node).then(img => {
            this.codeImage = img
            resolve(this.view)
          })
        })
    })
  },

  onStart() {
    this.run('images')
  },

  /** 存成 PDF：和"存相册"共用同一条渲染流水线，只是最后一步从落相册改成拼文件 */
  onPdf() {
    this.run('pdf')
  },

  run(kind) {
    if (this.data.running) return
    if (!this.data.n) {
      this.setData({ note: i18n.t('album:empty') })
      return
    }

    this.stopped = false
    this.setData({ running: true, idle: false, pct: 0, note: '', progress: i18n.t('album:preparing') })

    const picked = this.picked || album.pick(store.list(), { scope: this.data.scope, tag: this.data.tag })
    const pages = album.buildPages(picked.list, { licensed: this.data.licensed })
    const total = pages.length

    const opts = {
      baseDpr: this.baseDpr,
      // 画布 CSS 高必须等于当前页高，否则 canvasToTempFilePath 只截到顶上那块。
      // setData 是异步的，这里用回调把它包成 Promise，绘制会等布局落地
      prepare: h => new Promise(resolve => this.setData({ cvH: Math.round(h) }, resolve)),
      codeImage: this.codeImage,
      now: Date.now(),
      // 成册跟着成图页选的那套配色与署名走：同一份记录，两个出口不该有两个颜色
      palette: palette.get(palette.saved()),
      sign: deco.getSign(),
      shouldStop: () => this.stopped,
      onProgress: p => {
        if (this.stopped && p.phase === 'start') return
        if (p.phase === 'start') {
          this.setData({ progress: i18n.t('album:progress', { i: p.index + 1, n: total }) })
        } else {
          const pct = total ? Math.round((p.done / total) * 100) : 100
          this.setData({ pct: pct })
        }
      }
    }

    this.ensureView()
      .then(view => {
        if (kind !== 'pdf') {
          return album.exportAll(
            view,
            pages,
            Object.assign({}, opts, { save: path => this.saveToAlbum(path) })
          )
        }
        const t = this.data.t
        this.setData({ progress: t.pdf_busy })
        return album.exportPdf(view, pages, opts)
      })
      .then(res => {
        if (kind === 'pdf') {
          if (!res.path) {
            this.setData({ running: false, progress: '', note: i18n.t('album:done_part', { n: 0 }) })
            return
          }
          this.setData({ running: false, progress: '', pct: 100, note: i18n.t('album:pdf_done', { n: res.pageCount }) })
          this.openPdf(res.path)
          return
        }
        let note
        if (res.stopped) note = i18n.t('album:done_part', { n: res.done })
        else if (res.failed) note = i18n.t('album:done_fail', { n: res.done, f: res.failed })
        else note = i18n.t('album:done', { n: res.done })
        this.setData({ running: false, progress: '', pct: 100, note: note })
      })
      .catch(err => {
        console.warn('[album] 导出中止', err)
        const key = kind === 'pdf' ? 'album:pdf_fail' : 'album:fail'
        this.setData({ running: false, progress: '', note: i18n.t(key) })
      })
  },

  /** 用系统的文档预览打开：右上角菜单里能直接转发，不用再做一个"分享"按钮 */
  openPdf(path) {
    wx.openDocument({
      filePath: path,
      fileType: 'pdf',
      showMenu: true,
      fail: err => {
        console.warn('[album] 打不开 PDF', err)
        this.setData({ note: i18n.t('album:pdf_open_fail') })
      }
    })
  },

  onStop() {
    if (!this.data.running) return
    this.stopped = true
    this.setData({ progress: i18n.t('album:stopping') })
  },

  saveToAlbum(path) {
    return new Promise((resolve, reject) => {
      wx.saveImageToPhotosAlbum({
        filePath: path,
        success: () => resolve(),
        fail: err => {
          const msg = String((err && err.errMsg) || '')
          // 用户主动取消保存：停下来，别继续弹
          if (msg.indexOf('cancel') >= 0) {
            this.stopped = true
            reject(err)
            return
          }
          if (msg.indexOf('auth') >= 0 || msg.indexOf('deny') >= 0) {
            this.stopped = true
            this.askPermission()
            reject(err)
            return
          }
          reject(err)
        }
      })
    })
  },

  askPermission() {
    const t = this.data.t
    dialog
      .confirm({ title: t.perm_title, text: t.perm_text, confirmText: t.perm_go })
      .then(r => {
        if (r.confirmed) wx.openSetting({})
      })
  }
})
