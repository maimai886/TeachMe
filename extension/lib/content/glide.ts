// 目前這一小句的高亮：畫成浮在原文上的色塊，換句子時從上一句滑到下一句（CSS Highlight API 不能做動畫）。
// 網頁和 PDF／DOCX 檢視頁共用。色塊不接收滑鼠、不改網頁排版；位置用頁面座標，捲動時自然跟著走。

const LAYER_STYLE = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483640;'
const BOX_STYLE = 'position:absolute;left:0;top:0;border-radius:3px;will-change:transform,opacity;'
const TRANSITION = 'transform .2s cubic-bezier(.2,.8,.2,1),width .2s cubic-bezier(.2,.8,.2,1),height .2s cubic-bezier(.2,.8,.2,1),opacity .18s ease-out'
/** 跳太遠（例如換到下一頁）就不滑，直接淡入，才不會整個畫面飛過去 */
const MAX_GLIDE_PX = 600
/** 收起前等多久（這段時間內換到下一句就用滑的） */
const CLEAR_GRACE_MS = 300

type Box = { x: number; y: number; w: number; h: number }

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 一個 Range 換成一行一個的長方形（同一行的多個片段合併） */
function lineBoxes(ranges: Range[]): Box[] {
  const rects = ranges.flatMap((r) => [...r.getClientRects()]).filter((r) => r.width > 0.5 && r.height > 0.5)
  rects.sort((a, b) => a.top - b.top || a.left - b.left)
  const lines: DOMRect[][] = []
  for (const r of rects) {
    const line = lines.find((l) => Math.abs(l[0].top - r.top) < Math.max(3, r.height * 0.4))
    if (line) line.push(r)
    else lines.push([r])
  }
  return lines.map((l) => {
    const left = Math.min(...l.map((r) => r.left))
    const right = Math.max(...l.map((r) => r.right))
    const top = Math.min(...l.map((r) => r.top))
    const bottom = Math.max(...l.map((r) => r.bottom))
    return { x: left - 1, y: top - 1, w: right - left + 2, h: bottom - top + 2 }
  })
}

export class Glide {
  private layer: HTMLDivElement | null = null
  private boxes: HTMLDivElement[] = []
  private ranges: Range[] = []
  private raf = 0
  private clearTimer = 0
  private color = 'rgba(255,176,0,.42)'
  private blend = 'multiply'

  constructor() {
    const refresh = () => {
      cancelAnimationFrame(this.raf)
      this.raf = requestAnimationFrame(() => this.place(false))
    }
    // 網頁排版變了（推開側邊欄、視窗大小、圖片載入）或捲動的不是整頁：重新對位，不滑動
    addEventListener('resize', refresh)
    addEventListener('scroll', (e) => e.target !== document && refresh(), true)
    if (document.body) new ResizeObserver(refresh).observe(document.body)
  }

  /** 整個拿掉（擴充失效時） */
  destroy(): void {
    clearTimeout(this.clearTimer)
    this.ranges = []
    this.boxes = []
    this.layer?.remove()
    this.layer = null
  }

  /** 換到新的句子（空陣列：收起來） */
  set(ranges: Range[]): void {
    this.ranges = ranges
    clearTimeout(this.clearTimer)
    // 句子之間常常先收起再馬上換下一句：等一下再收，下一句來了就直接滑過去
    if (!ranges.length && this.boxes.length) this.clearTimer = window.setTimeout(() => this.place(true), CLEAR_GRACE_MS)
    else this.place(true)
  }

  private ensureLayer(): HTMLDivElement {
    if (this.layer?.isConnected) return this.layer
    this.layer = document.createElement('div')
    this.layer.setAttribute('data-teachme-glide', '')
    this.layer.style.cssText = LAYER_STYLE
    document.documentElement.append(this.layer)
    // 淺色網頁用 multiply（像螢光筆，字不會變色）；深色網頁用一般疊色
    const bg = getComputedStyle(document.body ?? document.documentElement).backgroundColor
    const m = bg.match(/\d+(\.\d+)?/g)?.map(Number)
    const dark = !!m && (m[3] ?? 1) > 0.5 && m[0] * 0.3 + m[1] * 0.59 + m[2] * 0.11 < 110
    if (dark) {
      this.color = 'rgba(255,176,0,.32)'
      this.blend = 'normal'
    }
    return this.layer
  }

  private place(animate: boolean): void {
    const targets = this.ranges.length ? lineBoxes(this.ranges) : []
    if (!targets.length && !this.boxes.length) return
    const layer = this.ensureLayer()
    const origin = layer.getBoundingClientRect()
    const toLocal = (b: Box): Box => ({ ...b, x: b.x - origin.left, y: b.y - origin.top })
    const local = targets.map(toLocal)
    const motion = animate && !reducedMotion()
    const prev = this.boxes[0] ? this.read(this.boxes[0]) : null
    const far = !prev || !local[0] || Math.hypot(prev.x - local[0].x, prev.y - local[0].y) > MAX_GLIDE_PX

    // 多出來的色塊淡出
    for (const el of this.boxes.splice(local.length)) {
      if (!motion) el.remove()
      else {
        el.style.transition = TRANSITION
        el.style.opacity = '0'
        setTimeout(() => el.remove(), 200)
      }
    }
    local.forEach((b, i) => {
      let el = this.boxes[i]
      if (el && motion && far) {
        // 太遠：舊的淡出，新的原地淡入
        const old = el
        old.style.transition = TRANSITION
        old.style.opacity = '0'
        setTimeout(() => old.remove(), 200)
        el = undefined as unknown as HTMLDivElement
      }
      if (!el) {
        el = document.createElement('div')
        el.style.cssText = BOX_STYLE
        el.style.background = this.color
        el.style.mixBlendMode = this.blend
        // 新增的一行：從上一行的位置長出來（沒有上一行就原地淡入）
        const from = !far && i > 0 && this.boxes[i - 1] ? this.read(this.boxes[i - 1]) : b
        el.style.transition = 'none'
        this.write(el, from, false)
        el.style.opacity = '0'
        layer.append(el)
        this.boxes[i] = el
        void el.offsetWidth // 先套用起點，下一步才會有過渡
      }
      el.style.transition = motion ? TRANSITION : 'none'
      this.write(el, b, true)
    })
  }

  private write(el: HTMLDivElement, b: Box, visible: boolean): void {
    el.style.transform = `translate(${b.x}px,${b.y}px)`
    el.style.width = `${b.w}px`
    el.style.height = `${b.h}px`
    if (visible) el.style.opacity = '1'
    el.dataset.box = `${b.x},${b.y},${b.w},${b.h}`
  }

  private read(el: HTMLDivElement): Box {
    const [x, y, w, h] = (el.dataset.box ?? '0,0,0,0').split(',').map(Number)
    return { x, y, w, h }
  }
}
