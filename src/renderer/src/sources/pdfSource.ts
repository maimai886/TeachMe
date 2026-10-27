// PDF 來源：用 pdf.js 照原版面畫出每一頁（canvas + 文字層），切段，並在文字層上高亮目前段落。
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import type { Segment } from '@shared/types'
import type { LessonSource } from './types'
import { segmentPage, SEGMENTER_VERSION, type PdfTextItem } from './pdfSegments'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// cmaps / standard_fonts 由 scripts/copy-pdfjs-assets.mjs 複製到 renderer 的 public/pdfjs
const ASSET_BASE = new URL('pdfjs/', document.baseURI).href

interface PageState {
  num: number
  page: PDFPageProxy
  el: HTMLDivElement
  viewport: PageViewport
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
    const width = container.clientWidth - 48
    const segments: Segment[] = []
    const src = new PdfSource(`pdf-${hash}-s${SEGMENTER_VERSION}`, title, segments, task, container)

    for (let num = 1; num <= doc.numPages; num++) {
      const page = await doc.getPage(num)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.min(2, Math.max(0.6, width / base.width))
      const viewport = page.getViewport({ scale })
      const textContent = await page.getTextContent()
      const items = textContent.items.filter((it): it is typeof it & PdfTextItem => 'str' in it)
      const { segments: segs, itemSeg } = segmentPage(items, num)
      segments.push(...segs)

      const el = document.createElement('div')
      el.className = 'pdf-page'
      el.dataset.page = String(num)
      el.style.width = `${Math.floor(viewport.width)}px`
      el.style.height = `${Math.floor(viewport.height)}px`
      el.style.setProperty('--scale-factor', String(scale))
      el.style.setProperty('--total-scale-factor', String(scale))
      el.style.setProperty('--scale-round-x', '1px')
      el.style.setProperty('--scale-round-y', '1px')
      container.append(el)

      const state: PageState = {
        num,
        page,
        el,
        viewport,
        items,
        textContent,
        itemSegId: itemSeg.map((i) => (i >= 0 ? segs[i].id : null)),
        rendered: false,
        rendering: false
      }
      src.pages.push(state)
      for (const s of segs) src.segPage.set(s.id, state)
      src.observer.observe(el)
    }
    return src
  }

  private async renderPage(p: PageState): Promise<void> {
    if (p.rendered || p.rendering) return
    p.rendering = true
    const dpr = window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(p.viewport.width * dpr)
    canvas.height = Math.floor(p.viewport.height * dpr)
    canvas.style.width = `${Math.floor(p.viewport.width)}px`
    canvas.style.height = `${Math.floor(p.viewport.height)}px`
    p.el.append(canvas)
    await p.page.render({
      canvas,
      viewport: p.viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined
    }).promise

    const layer = document.createElement('div')
    layer.className = 'textLayer'
    p.el.append(layer)
    const tl = new pdfjs.TextLayer({ textContentSource: p.textContent, container: layer, viewport: p.viewport })
    await tl.render()
    tl.textDivs.forEach((div, i) => {
      const id = p.itemSegId[i]
      if (id) div.dataset.seg = id
    })
    p.rendered = true
    p.rendering = false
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
    const box = document.createElement('div')
    box.className = 'tm-hlbox'
    const pad = 6
    box.style.left = `${left - pageRect.left - pad}px`
    box.style.top = `${top - pageRect.top - pad}px`
    box.style.width = `${right - left + pad * 2}px`
    box.style.height = `${bottom - top + pad * 2}px`
    p.el.append(box)
    this.box = box
    if (this.pendingScroll) {
      this.pendingScroll = false
      box.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  private handleClick = (e: MouseEvent): void => {
    if (window.getSelection()?.toString()) return // 在選字，不是點段落
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-seg]')
    if (el?.dataset.seg) this.onSegmentClick?.(el.dataset.seg)
  }

  dispose(): void {
    this.observer.disconnect()
    this.container.removeEventListener('click', this.handleClick)
    this.container.replaceChildren()
    void this.task.destroy()
  }
}
