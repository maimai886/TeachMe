// 頁面上的 TeachMe 容器（網頁的內容腳本、PDF／DOCX 檢視頁共用）。
// 只有一個 iframe（指向擴充的 sidebar.html），播放引擎在裡面，所以「小播放列」和「側邊欄」切換時播放不會中斷：
// - 小播放列（預設）：浮在頁面底部，可以拖動位置，捲動閱讀時變淡
// - 側邊欄：詳細設定和完整內容；推開原頁（寬度不超過視窗的 30%），太窄的視窗改成浮在上面
// 容器放在 Shadow DOM 裡，CSS 和原網頁互不影響；iframe 是擴充的 origin，不受網頁 CSP 限制，麥克風只要授權一次。

import { extAlive } from '../alive'

export type Layout = 'mini' | 'sidebar'

export interface HostState {
  visible: boolean
  layout: Layout
  width: number
  /** true：推開原頁；false：浮在上面 */
  push: boolean
  /** 小播放列離右下角的距離 */
  miniRight: number
  miniBottom: number
}

const KEY = 'teachme.host'
const DEFAULTS: HostState = { visible: false, layout: 'mini', width: 340, push: true, miniRight: 12, miniBottom: 12 }
const MIN_WIDTH = 320
const MAX_PUSH_RATIO = 0.3
const PUSH_STYLE_ID = 'teachme-push-style'
/** 動畫：150–250 ms、ease-out；系統設定「減少動態效果」時不做 */
const EASE = 'cubic-bezier(.2,.8,.2,1)'
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const animate = (el: Element, frames: Keyframe[], ms = 200) =>
  reducedMotion() ? null : el.animate(frames, { duration: ms, easing: EASE })

const CSS_TEXT = `
:host { all: initial; }
.frame { position: fixed; z-index: 2147483646; border: 0; background: transparent; color-scheme: normal; display: block; }
.frame.mini { opacity: .96; transition: opacity .25s; }
.frame.mini.faded { opacity: .35; }
.frame.mini:hover { opacity: 1; }
.frame.sidebar { top: 0; right: 0; height: 100vh; box-shadow: -2px 0 12px rgba(0,0,0,.12); }
.resize { position: fixed; top: 0; width: 8px; height: 100vh; cursor: ew-resize; z-index: 2147483647; }
.overlay { position: fixed; inset: 0; z-index: 2147483647; cursor: grabbing; }
.overlay.ew { cursor: ew-resize; }
.bubble {
  position: absolute; z-index: 2147483645; max-width: min(420px, 80vw); padding: 10px 14px 10px 12px; border-radius: 12px;
  background: #fffbea; color: #3d3200; border: 1px solid #f0d36b; box-shadow: 0 4px 16px rgba(0,0,0,.15);
  font: 14px/1.6 -apple-system, BlinkMacSystemFont, 'PingFang TC', 'Noto Sans TC', sans-serif;
}
.bubble b { color: #9a6b00; margin-right: 6px; }
.bubble button { all: unset; cursor: pointer; float: right; margin-left: 8px; color: #9a6b00; font-size: 16px; line-height: 1; }
@media (prefers-color-scheme: dark) { .bubble { background: #2e2810; color: #f5e9b8; border-color: #6b5a1e; } .bubble b, .bubble button { color: #ffd76a; } }
`

export class TeachMeHost {
  private root: ShadowRoot
  private frame: HTMLIFrameElement | null = null
  private handle: HTMLDivElement | null = null
  private bubbleEl: HTMLDivElement | null = null
  private state: HostState = { ...DEFAULTS }
  /** 小播放列 iframe 的大小：和裡面看得到的介面一樣大（透明的地方不擋原網頁的滑鼠） */
  private miniWidth = 520
  private miniHeight = 64
  private fadeTimer = 0
  /** 正在拖拉寬度：每一步直接改，不做推開動畫 */
  private dragging = false

  private hostEl: HTMLElement
  private onResize = () => this.apply()
  private pushStyle: HTMLElement | null = null

  constructor(private frameSrc: () => Promise<string>, private notifyLayout: (layout: Layout | 'hidden') => void) {
    const host = document.createElement('teachme-host')
    host.style.cssText = 'all: initial;'
    this.hostEl = host
    this.root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = CSS_TEXT
    this.root.append(style)
    document.documentElement.append(host)
    window.addEventListener('scroll', this.onScroll, { passive: true })
    window.addEventListener('resize', this.onResize)
  }

  async init(): Promise<void> {
    if (!extAlive()) return
    const all = (await chrome.storage.local.get(KEY).catch(() => ({}))) as Record<string, unknown>
    const saved = all[KEY] as Partial<HostState> | undefined
    this.state = { ...DEFAULTS, ...saved }
    if (this.state.visible) await this.show()
  }

  private save(): void {
    if (!extAlive()) return
    chrome.storage.local.set({ [KEY]: this.state }).catch(() => {})
  }

  /** 小播放列在畫面上的位置（擴充失效時，提示放在同一個地方） */
  get miniSpot(): { right: number; bottom: number } {
    return { right: this.state.miniRight, bottom: this.state.miniBottom }
  }

  /** 擴充失效（重新載入、更新）：整個拿掉，原頁的推開也還原。不寫入設定 */
  destroy(): void {
    window.removeEventListener('scroll', this.onScroll)
    window.removeEventListener('resize', this.onResize)
    this.frame?.remove()
    this.frame = null
    this.handle?.remove()
    this.bubbleEl?.remove()
    this.dragging = true // 還原推開時不做動畫
    this.setPushMargin(0)
    this.hostEl.remove()
  }

  get visible(): boolean {
    return this.state.visible
  }

  async show(layout?: Layout): Promise<void> {
    if (layout) this.state.layout = layout
    this.state.visible = true
    if (!this.frame) {
      this.frame = document.createElement('iframe')
      this.frame.className = 'frame'
      this.frame.allow = 'microphone; autoplay'
      this.frame.setAttribute('allowtransparency', 'true')
      this.frame.src = await this.frameSrc()
      this.root.append(this.frame)
      this.apply()
      this.enter()
    } else this.apply()
    this.save()
  }

  /** 出現：小播放列從下面淡入浮上來，側邊欄從右邊滑進來 */
  private enter(): void {
    if (!this.frame) return
    animate(
      this.frame,
      this.state.layout === 'mini'
        ? [{ opacity: 0, transform: 'translateY(12px) scale(.98)' }, { opacity: 1, transform: 'none' }]
        : [{ transform: 'translateX(100%)' }, { transform: 'none' }],
      this.state.layout === 'mini' ? 200 : 240
    )
  }

  hide(): void {
    this.state.visible = false
    const f = this.frame
    this.frame = null
    const layout = this.state.layout
    // 先收起頁面（推開的寬度一次還原），容器在上面滑出去
    this.apply()
    if (f) {
      const a = animate(
        f,
        layout === 'mini'
          ? [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(12px) scale(.98)' }]
          : [{ transform: 'none' }, { transform: 'translateX(100%)' }],
        180
      )
      if (a) a.onfinish = () => f.remove()
      else f.remove()
    }
    this.save()
    this.notifyLayout('hidden')
  }

  toggle(): void {
    if (this.state.visible) this.hide()
    else void this.show()
  }

  setLayout(layout: Layout): void {
    if (layout === this.state.layout) return
    this.state.layout = layout
    this.apply()
    this.enter()
    this.save()
  }

  setPush(push: boolean): void {
    this.state.push = push
    this.apply()
    this.save()
  }

  /** 小播放列的介面大小變了（展開提問框、答案卡）：iframe 跟著變，往上長 */
  setMiniSize(w: number, h: number): void {
    this.miniWidth = Math.max(200, Math.min(w, innerWidth - 16))
    this.miniHeight = Math.max(40, Math.min(h, innerHeight - 16))
    this.apply()
  }

  /** 側邊欄推開原頁的寬度：不超過視窗 30%；放不下 320 px 就改成浮在上面 */
  private pushWidth(): number {
    const max = innerWidth * MAX_PUSH_RATIO
    return max < MIN_WIDTH ? 0 : Math.min(this.state.width, max)
  }

  private apply(): void {
    const f = this.frame
    let push = 0
    this.handle?.remove()
    this.handle = null
    if (f && this.state.visible) {
      f.classList.toggle('mini', this.state.layout === 'mini')
      f.classList.toggle('sidebar', this.state.layout === 'sidebar')
      if (this.state.layout === 'mini') {
        const w = this.miniWidth
        const right = Math.max(0, Math.min(this.state.miniRight, innerWidth - w))
        const bottom = Math.max(0, Math.min(this.state.miniBottom, innerHeight - this.miniHeight))
        Object.assign(f.style, { right: `${right}px`, bottom: `${bottom}px`, top: '', height: `${this.miniHeight}px`, width: `${w}px` })
      } else {
        push = this.state.push ? this.pushWidth() : 0
        const w = push || Math.max(MIN_WIDTH, Math.min(this.state.width, innerWidth * 0.9))
        Object.assign(f.style, { right: '0px', bottom: '', top: '0px', height: '100vh', width: `${w}px` })
        this.handle = document.createElement('div')
        this.handle.className = 'resize'
        this.handle.style.right = `${w - 4}px`
        this.handle.addEventListener('pointerdown', (e) => this.drag('resize', e.clientX, e.clientY))
        this.root.append(this.handle)
      }
      this.notifyLayout(this.state.layout)
    }
    this.setPushMargin(push)
  }

  /** 被推開時改過位置的固定元素（關掉時還原） */
  private moved = new Map<HTMLElement, { right: string; maxWidth: string }>()

  /**
   * 推開：把原頁的右邊空出來，不動網頁的其他排版。
   * - html 加 margin-right，再設 position: relative（用絕對定位排版的網站，例如 docsify，也會跟著縮）
   * - 固定在右邊、會被側邊欄蓋住的元素（頂部列、右下角按鈕）往左移；關掉時還原
   */
  private setPushMargin(px: number): void {
    // 只動自己建的那個 style（擴充更新後，新舊兩份內容腳本可能同時在頁面上）
    let style = this.pushStyle?.isConnected ? this.pushStyle : null
    if (!px) {
      if (!style && !this.moved.size) return
      this.flip(() => {
        style?.remove()
        this.pushStyle = null
        for (const [el, o] of this.moved) {
          el.style.right = o.right
          el.style.maxWidth = o.maxWidth
        }
        this.moved.clear()
      })
      return
    }
    if (!style) {
      style = document.createElement('style')
      style.id = PUSH_STYLE_ID
      ;(document.head ?? document.documentElement).append(style)
      this.pushStyle = style
    }
    const css = `html{margin-right:${Math.round(px)}px!important;position:relative!important}`
    if (style.textContent === css) return this.moveFixed(px)
    this.flip(() => {
      style!.textContent = css
      this.moveFixed(px)
    })
  }

  /**
   * 推開／收回的動畫：寬度只改一次（不讓網頁每一格都重排），
   * 再用 transform 把內容從原本的位置滑到新位置（FLIP）。
   */
  private flip(change: () => void): void {
    const probe = () => {
      const el = document.elementFromPoint(innerWidth * 0.3, innerHeight * 0.4)
      return el && !el.closest('teachme-host') ? el.getBoundingClientRect().left : null
    }
    const before = reducedMotion() || this.dragging ? null : probe()
    change()
    const after = before === null ? null : probe()
    const body = document.body
    if (before === null || after === null || !body || Math.abs(before - after) < 2) return
    animate(body, [{ transform: `translateX(${before - after}px)` }, { transform: 'none' }], 220)
  }

  private moveFixed(px: number): void {
    const limit = innerWidth - px
    // 用 100vw 寫死寬度的版面容器（body 下兩層以內）：限制最大寬度，裡面用絕對定位的內容才會跟著縮
    const top = document.body ? [...document.body.children].flatMap((c) => [c, ...c.children]) : []
    for (const el of top as HTMLElement[]) {
      if (el.closest('teachme-host') || !(el instanceof HTMLElement)) continue
      const cs = getComputedStyle(el)
      if (cs.position === 'fixed' || cs.position === 'sticky') continue
      const saved = this.moved.get(el) ?? { right: el.style.right, maxWidth: el.style.maxWidth }
      el.style.maxWidth = saved.maxWidth
      const r = el.getBoundingClientRect()
      if (r.right <= limit + 1 || r.width < innerWidth * 0.5) {
        this.moved.delete(el)
        continue
      }
      this.moved.set(el, saved)
      el.style.maxWidth = `${Math.max(0, limit - Math.max(0, r.left))}px`
    }
    const els = document.body ? document.body.querySelectorAll<HTMLElement>('*') : []
    for (const el of els) {
      if (el.closest('teachme-host')) continue
      const cs = getComputedStyle(el)
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
      if (cs.position === 'sticky' && !this.moved.has(el)) continue
      const saved = this.moved.get(el) ?? { right: el.style.right, maxWidth: el.style.maxWidth }
      // 先還原再量，才不會重複位移
      el.style.right = saved.right
      el.style.maxWidth = saved.maxWidth
      const r = el.getBoundingClientRect()
      if (r.right <= limit + 1 || r.width === 0) {
        this.moved.delete(el)
        continue
      }
      this.moved.set(el, saved)
      if (r.width >= innerWidth * 0.6) el.style.maxWidth = `${limit - Math.max(0, r.left)}px` // 整條的頂部列：縮短
      else el.style.right = `${(parseFloat(cs.right) || 0) + px}px` // 右邊的小元素：往左移
    }
  }

  /** 拖動小播放列或拉側邊欄寬度：在整頁蓋一層透明的接收層（滑鼠移到 iframe 上也收得到） */
  drag(kind: 'move' | 'resize', startX: number, startY: number): void {
    const overlay = document.createElement('div')
    overlay.className = `overlay ${kind === 'resize' ? 'ew' : ''}`
    this.root.append(overlay)
    const s0 = { ...this.state }
    this.dragging = true
    // iframe 裡的座標換成頁面座標
    const rect = this.frame?.getBoundingClientRect()
    const ox = kind === 'move' && rect ? rect.left + startX : startX
    const oy = kind === 'move' && rect ? rect.top + startY : startY
    const move = (e: PointerEvent) => {
      if (kind === 'move') {
        this.state.miniRight = s0.miniRight - (e.clientX - ox)
        this.state.miniBottom = s0.miniBottom - (e.clientY - oy)
      } else {
        this.state.width = Math.max(MIN_WIDTH, Math.min(innerWidth * 0.9, innerWidth - e.clientX))
      }
      this.apply()
    }
    const up = () => {
      this.dragging = false
      overlay.remove()
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      this.save()
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
  }

  /** 捲動閱讀時小播放列變淡 */
  private onScroll = (): void => {
    if (!this.frame || this.state.layout !== 'mini') return
    this.frame.classList.add('faded')
    clearTimeout(this.fadeTimer)
    this.fadeTimer = window.setTimeout(() => this.frame?.classList.remove('faded'), 900)
  }

  /** 段落的補充：在原頁那段下方顯示一個小泡泡（浮動層，不改排版）；rect 是頁面座標 */
  bubble(rect: { left: number; top: number; bottom: number } | null, text?: string): void {
    const old = this.bubbleEl
    if (old && (!rect || !text || old.dataset.text !== text)) {
      // 收起或換一段：舊的淡出
      this.bubbleEl = null
      const a = animate(old, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }], 160)
      if (a) a.onfinish = () => old.remove()
      else old.remove()
    }
    if (!rect || !text) return
    if (this.bubbleEl) return this.placeBubble(this.bubbleEl, rect)
    this.bubbleEl = document.createElement('div')
    this.bubbleEl.className = 'bubble'
    this.bubbleEl.dataset.text = text
    this.root.append(this.bubbleEl)
    const b = this.bubbleEl
    b.replaceChildren()
    const close = document.createElement('button')
    close.textContent = '×'
    close.title = '關閉'
    close.onclick = () => this.bubble(null)
    const label = document.createElement('b')
    label.textContent = '補充'
    b.append(close, label, document.createTextNode(text))
    this.placeBubble(b, rect)
    animate(b, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 200)
  }

  private placeBubble(b: HTMLDivElement, rect: { left: number; bottom: number }): void {
    b.style.left = `${Math.max(8, rect.left)}px`
    b.style.top = `${rect.bottom + 8}px`
  }
}
