// PDF 來源：用 pdf.js 照原版面畫出每一頁（canvas + 文字層），切段，並在文字層上高亮目前段落。
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import type { FigureBox, Segment } from '@shared/types'
import type { LessonSource } from './types'
import { segmentPage, SEGMENTER_VERSION, type PdfTextItem } from './pdfSegments'
import { findFigures } from './pdfFigures'

/** 送給 AI 看的圖：長邊不超過 1568 px（Claude 建議的上限，超過只會多花錢） */
const IMAGE_LONG_EDGE = 1568

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// cmaps / standard_fonts 由 scripts/copy-pdfjs-assets.mjs 複製到 renderer 的 public/pdfjs
const ASSET_BASE = new URL('pdfjs/', document.baseURI).href

interface PageState {
  num: number
  page: PDFPageProxy
  el: HTMLDivElement
  viewport: PageViewport
  baseWidth: number
  items: PdfTextItem[]
  textContent: Awaited<ReturnType<PDFPageProxy['getTextContent']>>
  itemSegId: (string | null)[]
  rendered: boolean
  rendering: boolean
}

async function sha256(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class PdfSource implements LessonSource {
  readonly kind = 'pdf' as const
  onSegmentClick?: (sourceId: string) => void

  private pages: PageState[] = []
  private segPage = new Map<string, PageState>()
  private current: string | null = null
  private pendingScroll = false
  private observer: IntersectionObserver
  private box: HTMLDivElement | null = null
  /** 圖的 id → 在哪一頁、哪個位置 */
  private figBoxes = new Map<string, { page: number; box: FigureBox }>()
  private resizeObs: ResizeObserver
  private resizeTimer = 0
  private lastWidth = 0

  private constructor(
    readonly docKey: string,
    readonly title: string,
    readonly segments: Segment[],
    private task: PDFDocumentLoadingTask,
    private container: HTMLElement
  ) {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const p = this.pages[Number((e.target as HTMLElement).dataset.page) - 1]
          if (p) void this.renderPage(p)
        }
      },
      { root: container, rootMargin: '1200px 0px' }
    )
    container.addEventListener('click', this.handleClick)
    // 視窗或閱讀區改變寬度：頁面跟著縮放重畫（畫面縮小也不會超出去）
    this.resizeObs = new ResizeObserver(() => {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = window.setTimeout(() => this.relayout(), 200)
    })
    this.resizeObs.observe(container)
  }

  private fitScale(baseWidth: number): number {
    const width = this.container.clientWidth - 48
    return Math.min(2, Math.max(0.4, width / baseWidth))
  }

  private sizePage(p: PageState, scale: number): void {
    p.viewport = p.page.getViewport({ scale })
    p.el.style.width = `${Math.floor(p.viewport.width)}px`
    p.el.style.height = `${Math.floor(p.viewport.height)}px`
    p.el.style.setProperty('--scale-factor', String(scale))
    p.el.style.setProperty('--total-scale-factor', String(scale))
    p.el.style.setProperty('--scale-round-x', '1px')
    p.el.style.setProperty('--scale-round-y', '1px')
  }

  private relayout(): void {
    const width = this.container.clientWidth
    if (!width || Math.abs(width - this.lastWidth) < 8) return
    this.lastWidth = width
    let changed = false
    for (const p of this.pages) {
      const scale = this.fitScale(p.baseWidth)
      if (Math.abs(scale - p.viewport.scale) / p.viewport.scale < 0.03) continue
      changed = true
      this.sizePage(p, scale)
      if (p.rendering) continue // 畫到一半的那頁，畫完發現尺寸變了會自己重畫
      p.el.replaceChildren()
      p.rendered = false
      this.observer.unobserve(p.el)
      this.observer.observe(p.el)
    }
    if (changed && this.current) this.highlight(this.current)
  }

  static async open(data: Uint8Array, name: string, container: HTMLElement): Promise<PdfSource> {
    const hash = await sha256(data)
    const task = pdfjs.getDocument({
      data: data.slice(), // pdf.js 會把 buffer 轉移給 worker
      cMapUrl: `${ASSET_BASE}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${ASSET_BASE}standard_fonts/`
    })
    const doc = await task.promise
    const meta = await doc.getMetadata().catch(() => null)
    const metaTitle = (meta?.info as { Title?: string } | undefined)?.Title?.trim()
    // 很多 PDF 的 Title 只是產生它的檔名（例如 report.docx），那種就改用檔名
    const title = metaTitle && !/\.\w{2,5}$/.test(metaTitle) ? metaTitle : name.replace(/\.pdf$/i, '')

    container.replaceChildren()
    const segments: Segment[] = []
    const src = new PdfSource(`pdf-${hash}-s${SEGMENTER_VERSION}`, title, segments, task, container)
    src.lastWidth = container.clientWidth

    for (let num = 1; num <= doc.numPages; num++) {
      const page = await doc.getPage(num)
      const base = page.getViewport({ scale: 1 })
      const textContent = await page.getTextContent()
      const items = textContent.items.filter((it): it is typeof it & PdfTextItem => 'str' in it)
      const { segments: allSegs, itemSeg, tops, lefts } = segmentPage(items, num)
      // 圖片和圖表也當成段落，依位置插在文字段落之間（找圖失敗不影響文字）
      const figs = await findFigures(page).catch(() => [] as FigureBox[])
      const topOf = (i: number) => 1 - (tops[i] - base.viewBox[1]) / base.height
      const leftOf = (i: number) => (lefts[i] - base.viewBox[0]) / base.width
      // 畫在圖裡面的字（圖表的標籤、數字）算圖的一部分：不另外講，當成圖的說明一起給 AI
      const inside = (i: number, b: FigureBox) => {
        const t = topOf(i)
        const l = leftOf(i)
        return t >= b.y0 - 0.005 && t <= b.y1 + 0.005 && l >= b.x0 - 0.005 && l <= b.x1
      }
      const figText = figs.map(() => [] as string[])
      const keep: number[] = []
      allSegs.forEach((sg, i) => {
        const f = figs.findIndex((b) => inside(i, b))
        if (f >= 0) figText[f].push(sg.text)
        else keep.push(i)
      })
      const segs = keep.map((i) => allSegs[i])
      const keptIdx = new Map(keep.map((orig, k) => [orig, k]))
      const itemSegKept = itemSeg.map((i) => (i >= 0 && keptIdx.has(i) ? keptIdx.get(i)! : -1))
      const ordered: (Segment & { _top?: number })[] = keep.map((i) => ({ ...allSegs[i], _top: topOf(i) }))
      figs.forEach((box, k) => {
        const label = figText[k].join(' ').slice(0, 300)
        const fig: Segment & { _top?: number } = {
          id: `p${num}-fig${k + 1}`,
          text: `（第 ${num} 頁的第 ${k + 1} 張圖）`,
          location: `第 ${num} 頁`,
          figure: { imageKey: `page-${num}`, box, alt: label ? `圖裡的文字：${label}` : undefined },
          _top: box.y0
        }
        const at = ordered.findIndex((sg) => (sg._top ?? 0) > box.y0)
        ordered.splice(at < 0 ? ordered.length : at, 0, fig)
        src.figBoxes.set(fig.id, { page: num, box })
      })
      segments.push(...ordered.map(({ _top, ...sg }: Segment & { _top?: number }) => sg))

      const el = document.createElement('div')
      el.className = 'pdf-page'
      el.dataset.page = String(num)
      container.append(el)

      const state: PageState = {
        num,
        page,
        el,
        viewport: base,
        baseWidth: base.width,
        items,
        textContent,
        itemSegId: itemSegKept.map((i) => (i >= 0 ? segs[i].id : null)),
        rendered: false,
        rendering: false
      }
      src.sizePage(state, src.fitScale(base.width))
      src.pages.push(state)
      for (const s of segs) src.segPage.set(s.id, state)
      for (const id of src.figBoxes.keys()) if (src.figBoxes.get(id)!.page === num) src.segPage.set(id, state)
      src.observer.observe(el)
    }
    return src
  }

  private async renderPage(p: PageState): Promise<void> {
    if (p.rendered || p.rendering) return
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
    if (p.viewport !== vp) return void this.renderPage(p) // 畫的時候尺寸又變了：用新尺寸重畫
    tl.textDivs.forEach((div, i) => {
      const id = p.itemSegId[i]
      if (id) div.dataset.seg = id
    })
    p.el.replaceChildren(canvas, layer)
    p.rendered = true
    if (this.current && this.segPage.get(this.current) === p) this.applyHighlight()
  }

  highlight(sourceId: string | null): void {
    this.current = sourceId
    this.pendingScroll = true
    this.applyHighlight()
  }

  private applyHighlight(): void {
    for (const el of this.container.querySelectorAll('.tm-hl')) el.classList.remove('tm-hl')
    this.box?.remove()
    this.box = null
    const id = this.current
    if (!id) return
    const p = this.segPage.get(id)
    if (!p) return
    if (!p.rendered) {
      // 頁面還沒畫：先捲到那一頁，畫好後 renderPage 會再呼叫一次
      if (this.pendingScroll) p.el.scrollIntoView({ block: 'start', behavior: 'smooth' })
      void this.renderPage(p)
      return
    }
    const fig = this.figBoxes.get(id)
    if (fig) return this.drawBox(p, fig.box.x0 * p.el.clientWidth, fig.box.y0 * p.el.clientHeight,
      (fig.box.x1 - fig.box.x0) * p.el.clientWidth, (fig.box.y1 - fig.box.y0) * p.el.clientHeight)
    const spans = [...p.el.querySelectorAll<HTMLElement>(`[data-seg="${CSS.escape(id)}"]`)]
    if (!spans.length) return
    const pageRect = p.el.getBoundingClientRect()
    let top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity
    for (const s of spans) {
      s.classList.add('tm-hl')
      const r = s.getBoundingClientRect()
      if (!r.width && !r.height) continue
      top = Math.min(top, r.top)
      left = Math.min(left, r.left)
      right = Math.max(right, r.right)
      bottom = Math.max(bottom, r.bottom)
    }
    if (top === Infinity) return
    this.drawBox(p, left - pageRect.left, top - pageRect.top, right - left, bottom - top)
  }

  /** 在頁面上畫高亮框（頁面座標，px），需要時捲到畫面中間 */
  private drawBox(p: PageState, x: number, y: number, w: number, h: number): void {
    const box = document.createElement('div')
    box.className = 'tm-hlbox'
    const pad = 6
    box.style.left = `${x - pad}px`
    box.style.top = `${y - pad}px`
    box.style.width = `${w + pad * 2}px`
    box.style.height = `${h + pad * 2}px`
    p.el.append(box)
    this.box = box
    if (this.pendingScroll) {
      this.pendingScroll = false
      box.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  /** 有圖的頁面各畫一張 JPEG 給 AI 看（只畫有圖的頁，省錢） */
  async loadImages(): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    const pages = new Set([...this.figBoxes.values()].map((f) => f.page))
    for (const num of pages) {
      const p = this.pages[num - 1]
      const base = p.page.getViewport({ scale: 1 })
      const scale = Math.min(2, IMAGE_LONG_EDGE / Math.max(base.width, base.height))
      const vp = p.page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(vp.width)
      canvas.height = Math.floor(vp.height)
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await p.page.render({ canvas, viewport: vp }).promise
      out[`page-${num}`] = canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
    }
    return out
  }

  private handleClick = (e: MouseEvent): void => {
    if (window.getSelection()?.toString()) return // 在選字，不是點段落
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-seg]')
    if (el?.dataset.seg) this.onSegmentClick?.(el.dataset.seg)
  }

  dispose(): void {
    this.observer.disconnect()
    this.resizeObs.disconnect()
    clearTimeout(this.resizeTimer)
    this.container.removeEventListener('click', this.handleClick)
    this.container.replaceChildren()
    void this.task.destroy()
  }
}
