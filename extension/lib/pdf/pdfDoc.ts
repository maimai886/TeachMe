// PDF 檢視：pdf.js 照原版面畫（canvas＋文字層），切段（含每個字的位置），兩層高亮畫在文字層的 span 上
// （CSS Custom Highlight API，不改 DOM），圖片和圖表當成段落並用外框標出。
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import type { FigureBox, Segment } from '../shared/types'
import type { HighlightCmd } from '../messages'
import { findFigures } from './pdfFigures'
import { Glide } from '../content/glide'
import { segmentPage, SEGMENTER_VERSION, type ItemPos, type PdfTextItem } from './pdfSegments'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
const ASSET_BASE = chrome.runtime.getURL('/pdfjs/')
const IMAGE_LONG_EDGE = 1568

interface PageState {
  num: number
  page: PDFPageProxy
  el: HTMLDivElement
  viewport: PageViewport
  baseWidth: number
  textContent: Awaited<ReturnType<PDFPageProxy['getTextContent']>>
  /** 文字層的 span（畫好後才有），index 對應文字項目 */
  spans: HTMLElement[] | null
  itemSeg: (string | null)[]
  rendered: boolean
  rendering: boolean
}

async function sha256(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class PdfDoc {
  segments: Segment[] = []
  docKey = ''
  title = ''
  onJump?: (segId: string, offset: number) => void
  private pages: PageState[] = []
  private segPage = new Map<string, PageState>()
  private maps = new Map<string, ItemPos[]>()
  private figBoxes = new Map<string, { page: number; box: FigureBox }>()
  private observer: IntersectionObserver
  private resizeObs: ResizeObserver
  private resizeTimer = 0
  private lastWidth = 0
  private current: HighlightCmd | null = null
  private box: HTMLDivElement | null = null
  /** 目前這一小句：浮動色塊，換句時滑過去 */
  private glide = new Glide()
  private scrollPending = false

  private constructor(private task: PDFDocumentLoadingTask, private container: HTMLElement) {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) void this.renderPage(this.pages[Number((e.target as HTMLElement).dataset.page) - 1])
      },
      { root: null, rootMargin: '1200px 0px' }
    )
    this.resizeObs = new ResizeObserver(() => {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = window.setTimeout(() => this.relayout(), 200)
    })
    this.resizeObs.observe(container)
    container.addEventListener('click', this.onClick)
  }

  static async open(data: Uint8Array, name: string, container: HTMLElement): Promise<PdfDoc> {
    const hash = await sha256(data)
    const task = pdfjs.getDocument({ data: data.slice(), cMapUrl: `${ASSET_BASE}cmaps/`, cMapPacked: true, standardFontDataUrl: `${ASSET_BASE}standard_fonts/` })
    const doc = await task.promise
    const meta = await doc.getMetadata().catch(() => null)
    const metaTitle = (meta?.info as { Title?: string } | undefined)?.Title?.trim()
    const d = new PdfDoc(task, container)
    d.title = metaTitle && !/\.\w{2,5}$/.test(metaTitle) ? metaTitle : name.replace(/\.pdf$/i, '')
    d.docKey = `pdf-${hash}-s${SEGMENTER_VERSION}`
    container.replaceChildren()
    d.lastWidth = container.clientWidth
    for (let num = 1; num <= doc.numPages; num++) {
      const page = await doc.getPage(num)
      const base = page.getViewport({ scale: 1 })
      const textContent = await page.getTextContent()
      const items = textContent.items.filter((it): it is typeof it & PdfTextItem => 'str' in it)
      const ps = segmentPage(items, num)
      const figs = await findFigures(page).catch(() => [] as FigureBox[])
      const topOf = (i: number) => 1 - (ps.tops[i] - base.viewBox[1]) / base.height
      const leftOf = (i: number) => (ps.lefts[i] - base.viewBox[0]) / base.width
      // 畫在圖裡面的字（圖表的標籤、數字）算圖的一部分
      const inside = (i: number, b: FigureBox) => {
        const t = topOf(i)
        const l = leftOf(i)
        return t >= b.y0 - 0.005 && t <= b.y1 + 0.005 && l >= b.x0 - 0.005 && l <= b.x1
      }
      const figText = figs.map(() => [] as string[])
      const keep: number[] = []
      ps.segments.forEach((sg, i) => {
        const f = figs.findIndex((b) => inside(i, b))
        if (f >= 0) figText[f].push(sg.text)
        else keep.push(i)
      })
      const ordered: (Segment & { _top: number })[] = keep.map((i) => ({ ...ps.segments[i], _top: topOf(i) }))
      figs.forEach((box, k) => {
        const label = figText[k].join(' ').slice(0, 300)
        const fig = {
          id: `p${num}-fig${k + 1}`,
          text: `（第 ${num} 頁的第 ${k + 1} 張圖）`,
          location: `第 ${num} 頁`,
          clauses: [],
          figure: { imageKey: `page-${num}`, box, alt: label ? `圖裡的文字：${label}` : undefined },
          _top: box.y0
        }
        const at = ordered.findIndex((sg) => sg._top > box.y0)
        ordered.splice(at < 0 ? ordered.length : at, 0, fig)
        d.figBoxes.set(fig.id, { page: num, box })
      })
      d.segments.push(...ordered.map(({ _top, ...sg }) => sg))
      for (const i of keep) d.maps.set(ps.segments[i].id, ps.maps[i])

      const el = document.createElement('div')
      el.className = 'pdf-page'
      el.dataset.page = String(num)
      container.append(el)
      const keptIds = new Set(keep.map((i) => ps.segments[i].id))
      const state: PageState = {
        num,
        page,
        el,
        viewport: base,
        baseWidth: base.width,
        textContent,
        spans: null,
        itemSeg: ps.itemSeg.map((i) => (i >= 0 && keptIds.has(ps.segments[i].id) ? ps.segments[i].id : null)),
        rendered: false,
        rendering: false
      }
      d.sizePage(state, d.fitScale(base.width))
      d.pages.push(state)
      for (const sg of ordered) d.segPage.set(sg.id, state)
      d.observer.observe(el)
    }
    return d
  }

  private fitScale(baseWidth: number): number {
    return Math.min(2, Math.max(0.4, (this.container.clientWidth - 48) / baseWidth))
  }

  private sizePage(p: PageState, scale: number): void {
    p.viewport = p.page.getViewport({ scale })
    p.el.style.width = `${Math.floor(p.viewport.width)}px`
    p.el.style.height = `${Math.floor(p.viewport.height)}px`
    for (const [k, v] of [['--scale-factor', String(scale)], ['--total-scale-factor', String(scale)], ['--scale-round-x', '1px'], ['--scale-round-y', '1px']])
      p.el.style.setProperty(k, v)
  }

  private relayout(): void {
    const width = this.container.clientWidth
    if (!width || Math.abs(width - this.lastWidth) < 8) return
    this.lastWidth = width
    for (const p of this.pages) {
      const scale = this.fitScale(p.baseWidth)
      if (Math.abs(scale - p.viewport.scale) / p.viewport.scale < 0.03) continue
      this.sizePage(p, scale)
      if (p.rendering) continue
      p.el.replaceChildren()
      p.rendered = false
      p.spans = null
      this.observer.unobserve(p.el)
      this.observer.observe(p.el)
    }
    if (this.current) this.highlight({ ...this.current, scroll: true })
  }

  private async renderPage(p: PageState): Promise<void> {
    if (!p || p.rendered || p.rendering) return
    p.rendering = true
    const vp = p.viewport
    const dpr = window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(vp.width * dpr)
    canvas.height = Math.floor(vp.height * dpr)
    canvas.style.width = `${Math.floor(vp.width)}px`
    canvas.style.height = `${Math.floor(vp.height)}px`
    const layer = document.createElement('div')
    layer.className = 'textLayer'
    await p.page.render({ canvas, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise
    const tl = new pdfjs.TextLayer({ textContentSource: p.textContent, container: layer, viewport: vp })
    await tl.render()
    p.rendering = false
    if (p.viewport !== vp) return void this.renderPage(p)
    tl.textDivs.forEach((div, i) => {
      const id = p.itemSeg[i]
      if (id) div.dataset.seg = id
    })
    p.spans = tl.textDivs
    p.el.replaceChildren(canvas, layer)
    p.rendered = true
    if (this.current && this.segPage.get(this.current.segId ?? '') === p) this.highlight(this.current)
  }

  /** 段落文字的 [start, end) 變成文字層上的 Range */
  private rangeOf(p: PageState, segId: string, start: number, end: number): Range | null {
    const map = this.maps.get(segId)
    if (!map?.length || !p.spans) return null
    const a = map[Math.max(0, Math.min(start, map.length - 1))]
    const b = map[Math.max(0, Math.min(end - 1, map.length - 1))]
    const sa = p.spans[a.item]?.firstChild
    const sb = p.spans[b.item]?.firstChild
    if (!sa || !sb) return null
    const r = document.createRange()
    try {
      r.setStart(sa, Math.min(a.off, (sa as Text).length))
      r.setEnd(sb, Math.min(b.off + 1, (sb as Text).length))
    } catch {
      return null
    }
    return r
  }

  highlight(cmd: HighlightCmd): void {
    const set = (name: string, ranges: Range[]) => (ranges.length ? CSS.highlights.set(name, new Highlight(...ranges)) : CSS.highlights.delete(name))
    this.box?.remove()
    this.box = null
    const newSeg = cmd.segId !== this.current?.segId
    if (newSeg || cmd.scroll) this.scrollPending = true
    this.current = cmd
    if (!cmd.segId) {
      this.glide.set([])
      return ['teachme-para', 'teachme-word'].forEach((n) => CSS.highlights.delete(n))
    }
    const p = this.segPage.get(cmd.segId)
    if (!p) return
    if (!p.rendered) {
      if (this.scrollPending) p.el.scrollIntoView({ block: 'start', behavior: 'smooth' })
      void this.renderPage(p)
      return
    }
    const fig = this.figBoxes.get(cmd.segId)
    if (fig) {
      ;['teachme-para', 'teachme-word'].forEach((n) => CSS.highlights.delete(n))
      this.glide.set([])
      const box = document.createElement('div')
      box.className = 'tm-hlbox'
      const W = p.el.clientWidth
      const H = p.el.clientHeight
      Object.assign(box.style, { left: `${fig.box.x0 * W - 6}px`, top: `${fig.box.y0 * H - 6}px`, width: `${(fig.box.x1 - fig.box.x0) * W + 12}px`, height: `${(fig.box.y1 - fig.box.y0) * H + 12}px` })
      p.el.append(box)
      this.box = box
      if (this.scrollPending) box.scrollIntoView({ block: 'center', behavior: 'smooth' })
      this.scrollPending = false
      return
    }
    const len = this.maps.get(cmd.segId)?.length ?? 0
    const para = this.rangeOf(p, cmd.segId, 0, len)
    set('teachme-para', para ? [para] : [])
    const clauses = (cmd.clauses ?? []).map((c) => this.rangeOf(p, cmd.segId!, c.start, c.end)).filter((r): r is Range => !!r)
    this.glide.set(clauses)
    const word = cmd.word ? this.rangeOf(p, cmd.segId, cmd.word.start, cmd.word.end) : null
    set('teachme-word', word ? [word] : [])
    const target = clauses[0] ?? para
    if (!target) return
    const rect = target.getBoundingClientRect()
    const margin = Math.min(140, innerHeight * 0.18)
    const out = rect.top < margin || rect.bottom > innerHeight - margin
    if (out || (this.scrollPending && (rect.top < 0 || rect.bottom > innerHeight))) window.scrollBy({ top: rect.top - innerHeight * 0.35, behavior: 'smooth' })
    this.scrollPending = false
  }

  private onClick = (e: MouseEvent): void => {
    if (window.getSelection()?.toString()) return
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-seg]')
    const id = el?.dataset.seg
    if (!el || !id) return
    const p = this.segPage.get(id)
    const map = this.maps.get(id)
    let offset = 0
    const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY)
    if (caret && p?.spans && map) {
      const item = p.spans.indexOf(el)
      const k = map.findIndex((m) => m.item === item && m.off >= caret.offset)
      offset = k >= 0 ? k : Math.max(0, map.findIndex((m) => m.item === item))
    }
    this.onJump?.(id, offset)
  }

  /** 某段在頁面上的位置（頁面座標；補充泡泡放在它下面） */
  segmentRect(segId: string): { left: number; top: number; bottom: number } | null {
    const p = this.segPage.get(segId)
    if (!p) return null
    const len = this.maps.get(segId)?.length ?? 0
    const r = (len && this.rangeOf(p, segId, 0, len)?.getBoundingClientRect()) || p.el.getBoundingClientRect()
    return { left: r.left + scrollX, top: r.top + scrollY, bottom: r.bottom + scrollY }
  }

  /** 有圖的頁面各畫一張 JPEG 給 AI 看（只畫有圖的頁） */
  async loadImages(): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const num of new Set([...this.figBoxes.values()].map((f) => f.page))) {
      const p = this.pages[num - 1]
      const base = p.page.getViewport({ scale: 1 })
      const vp = p.page.getViewport({ scale: Math.min(2, IMAGE_LONG_EDGE / Math.max(base.width, base.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(vp.width)
      canvas.height = Math.floor(vp.height)
      // print：不靠 requestAnimationFrame（分頁在背景時也畫得完）
      await p.page.render({ canvas, viewport: vp, intent: 'print' }).promise
      out[`page-${num}`] = canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
    }
    return out
  }

  dispose(): void {
    this.observer.disconnect()
    this.resizeObs.disconnect()
    this.container.removeEventListener('click', this.onClick)
    this.container.replaceChildren()
    void this.task.destroy()
  }
}
