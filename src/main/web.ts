// 網頁來源：在主視窗上疊一個 WebContentsView 開原網頁（保留原樣式、用自己的 cookie 分區），
// 由 preload/web.ts 在頁面裡抽正文、高亮。這裡管載入、換頁、錯誤，和畫面之間轉話。
import { app, BrowserWindow, ipcMain, WebContentsView } from 'electron'
import { join } from 'node:path'
import type { ViewBounds, WebExtract, WebState } from '@shared/types'
import { pageKey } from '@shared/url'

/** 登入後的 cookie 存在這個分區，下次開 App 還在 */
export const PARTITION = 'persist:teachme-web'
const EXTRACT_TIMEOUT_MS = 25000

export function normalizeUrl(input: string): string {
  let s = input.trim()
  if (!s) throw new Error('請輸入網址')
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`
  let u: URL
  try {
    u = new URL(s)
  } catch {
    throw new Error(`網址格式不對：${input}`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支援 http／https 網址')
  if (!u.hostname.includes('.') && u.hostname !== 'localhost') throw new Error(`網址格式不對：${input}`)
  return u.href
}

/** 只改 #錨點 不算換頁；hash 路由（#/…）算 */
const samePage = (a: string, b: string) => pageKey(a) === pageKey(b)

export class WebHost {
  private view: WebContentsView | null = null
  private bounds: ViewBounds = { x: 0, y: 0, width: 0, height: 0 }
  private visible = true
  private state: WebState = { nav: 0, url: '', title: '', phase: 'loading' }
  private extractSeq = 0
  /** 這次導覽已經載入失敗：Chromium 的錯誤頁也會觸發 did-finish-load，不要拿去抽正文 */
  private failed = false
  private pending = new Map<number, (r: WebExtract | { error: string }) => void>()

  constructor(private win: BrowserWindow) {
    ipcMain.on('tm:web:extracted', (e, seq: number, result: WebExtract | { error: string }) => {
      if (e.sender !== this.view?.webContents) return
      this.pending.get(seq)?.(result)
      this.pending.delete(seq)
    })
  }

  private emit(patch: Partial<WebState>): void {
    this.state = { ...this.state, ...patch }
    if (!this.win.isDestroyed()) this.win.webContents.send('web:state', this.state)
  }

  private ensureView(): WebContentsView {
    if (this.view) return this.view
    const view = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        preload: join(__dirname, '../preload/web.js'),
        contextIsolation: true, // 注入的腳本和網頁的 JS 互不干擾
        sandbox: true,
        nodeIntegration: false
      }
    })
    // 有些網站擋 Electron 的 User-Agent，用一般 Chrome 的
    view.webContents.setUserAgent(app.userAgentFallback.replace(/\s(teachme|Electron)\/\S+/gi, ''))
    view.setBackgroundColor('#ffffff')
    const wc = view.webContents

    // 開新視窗的連結改在同一個畫面開
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void wc.loadURL(url)
      return { action: 'deny' }
    })
    wc.on('did-start-navigation', (d) => {
      if (!d.isMainFrame || d.isSameDocument) return
      if (this.state.phase === 'loading' && d.url === this.state.url) return // open() 已經發過
      this.startNav(d.url)
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      // SPA 換頁（pushState 或 hash 路由）：文章網址變了才當成新文章
      if (!isMainFrame || samePage(url, this.state.url)) return
      this.startNav(url)
      void this.extract()
    })
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return // -3：被下一個導覽中斷，不是錯誤
      this.failed = true
      this.emit({ phase: 'error', url, blocking: true, error: `打不開這個網址（${desc || code}）` })
    })
    wc.on('did-navigate', (_e, url, code) => {
      // 404、403 這類：網址可能打錯或要登入。不抽正文，但頁面留著讓使用者登入或改點別頁
      if (code >= 400) {
        this.failed = true
        this.emit({ phase: 'error', url, error: `伺服器回應 ${code}：網址可能打錯，或要先登入` })
      }
    })
    wc.on('did-finish-load', () => {
      if (!this.failed) void this.extract()
    })
    wc.on('page-title-updated', (_e, title) => this.emit({ title }))
    wc.on('render-process-gone', (_e, d) => this.emit({ phase: 'error', blocking: true, error: `網頁當掉了（${d.reason}），請重新開啟` }))

    this.win.contentView.addChildView(view)
    view.setBounds(this.bounds)
    view.setVisible(this.visible)
    this.view = view
    return view
  }

  private startNav(url: string): void {
    this.failed = false
    for (const r of this.pending.values()) r({ error: 'navigated' })
    this.pending.clear()
    this.emit({ nav: this.state.nav + 1, url, title: '', phase: 'loading', error: undefined, blocking: false, segments: undefined })
  }

  async open(input: string): Promise<void> {
    let url: string
    try {
      url = normalizeUrl(input)
    } catch (e) {
      this.emit({ nav: this.state.nav + 1, url: input, title: '', phase: 'error', blocking: true, error: (e as Error).message, segments: undefined })
      return
    }
    const view = this.ensureView()
    const current = view.webContents.getURL()
    this.startNav(url)
    // 同一頁（例如重開同一篇）：瀏覽器不會再觸發載入完成，直接重抓正文
    if (current && samePage(current, url) && !view.webContents.isLoading()) {
      void this.extract()
      return
    }
    // loadURL 的 promise 在失敗時會 reject；錯誤已經由 did-fail-load 回報
    view.webContents.loadURL(url).catch(() => {})
  }

  /** 叫 preload 抽正文；preload 會先等頁面不再變動（SPA 內容晚到也抓得到） */
  async extract(): Promise<void> {
    const wc = this.view?.webContents
    if (!wc || wc.isDestroyed()) return
    const nav = this.state.nav
    const seq = ++this.extractSeq
    this.emit({ phase: 'extracting', url: wc.getURL(), title: wc.getTitle(), error: undefined })
    const result = await new Promise<WebExtract | { error: string }>((resolve) => {
      this.pending.set(seq, resolve)
      wc.send('tm:web:extract', seq)
      setTimeout(() => {
        if (this.pending.delete(seq)) resolve({ error: '抽正文逾時：頁面一直沒有載完' })
      }, EXTRACT_TIMEOUT_MS)
    })
    if (nav !== this.state.nav || seq !== this.extractSeq) return // 已經換頁或又抽了一次
    if ('error' in result) {
      if (result.error !== 'navigated') this.emit({ phase: 'error', error: result.error })
      return
    }
    if (!result.segments.length) {
      this.emit({ phase: 'error', error: '這個頁面找不到可以講的文字（可能要先登入，登入後會自動重抓）' })
      return
    }
    this.emit({ phase: 'ready', title: result.title || this.state.title, segments: result.segments })
  }

  highlight(sourceId: string | null): void {
    this.view?.webContents.send('tm:web:highlight', sourceId)
  }

  setBounds(b: ViewBounds): void {
    this.bounds = {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(0, Math.round(b.width)),
      height: Math.max(0, Math.round(b.height))
    }
    this.view?.setBounds(this.bounds)
  }

  setVisible(v: boolean): void {
    this.visible = v
    this.view?.setVisible(v)
  }

  close(): void {
    if (!this.view) return
    for (const r of this.pending.values()) r({ error: 'navigated' })
    this.pending.clear()
    this.win.contentView.removeChildView(this.view)
    this.view.webContents.close()
    this.view = null
    this.state = { nav: this.state.nav + 1, url: '', title: '', phase: 'loading' }
  }
}
