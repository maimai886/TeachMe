// 抽正文：Readability 決定哪些是正文，再對回原頁面的元素；段落文字直接從原頁面的文字節點整理出來（textmap），
// 所以高亮能精準對到原頁面。雜訊（字數統計、日期、作者、分享按鈕）過濾掉；程式碼、表格整塊當一個單位。
import { Readability } from '@mozilla/readability'
import type { Segment } from '../shared/types'
import { clausesOf } from '../shared/sentences'
import { buildTextMap, MATH, type TextMap } from './textmap'

const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption, dd, dt, td, th'
const UNIT = 'pre, table'
const MAX_SEGMENT_CHARS = 1500
const MAX_WEB_FIGURES = 20

const META_RE = /^(\d[\d,]*\s*(字|words?)\s*[|｜·・]?\s*)?(\d+\s*(分钟|分鐘|min(ute)?s?)(\s*read)?)?$|^(閱讀|阅读|reading)\s*(時間|时间|time)?[:：]?\s*\d+/i
const DATE_RE = /^(published|updated|發佈|發布|发布|更新|發表|日期)?[:：\s]*\d{4}\s*[-/年.]\s*\d{1,2}(\s*[-/月.]\s*\d{1,2}\s*日?)?/i
const AUTHOR_RE = /^(作者|撰文|文\s*[／/]|記者|记者|by\s)/i
const UI_RE = /^(分享|share|tweet|讚|赞|收藏|列印|打印|點擊|点击|上一[篇章頁页节]|下一[篇章頁页节]|返回|回到頂部|回到顶部|目錄|目录|評論|评论|留言|登入|登录|訂閱|订阅|💬)/i

export function isNoise(text: string): boolean {
  const t = text.trim()
  if (!t || !/[\p{L}\p{N}]/u.test(t)) return true
  if (META_RE.test(t)) return true
  if (t.length <= 40 && (DATE_RE.test(t) || AUTHOR_RE.test(t))) return true
  if (t.length <= 16 && UI_RE.test(t)) return true
  return false
}

const norm = (s: string) => s.replace(/\s+/g, '')
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()
const visible = (el: Element) => el.getClientRects().length > 0

export interface Mapped {
  el: Element
  map: TextMap | null
  key: string
}

/** 抽出來的段落：id → 頁面元素和文字位置表 */
export const mapped = new Map<string, Mapped>()

interface Block {
  raw: string
  kind: 'text' | 'code' | 'table'
}

function contentBlocks(root: ParentNode, keep: (el: Element) => boolean = () => true): Block[] {
  const out: Block[] = []
  for (const el of root.querySelectorAll(`${BLOCK}, ${UNIT}`)) {
    if (!keep(el)) continue
    if (el.matches(UNIT)) {
      if (el.parentElement?.closest(UNIT)) continue
      out.push({ raw: tidy(el.textContent ?? ''), kind: el.matches('pre') ? 'code' : 'table' })
      continue
    }
    if (el.closest(UNIT) || el.querySelector(BLOCK)) continue
    const raw = tidy(el.textContent ?? '')
    if (isNoise(raw)) continue
    out.push({ raw, kind: 'text' })
  }
  return out
}

function collectElements(): { els: Element[]; texts: string[] } {
  const els: Element[] = []
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME'])
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (skip.has((n as Element).tagName.toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walker.nextNode(); n; n = walker.nextNode()) els.push(n as Element)
  return { els, texts: els.map((e) => norm(e.textContent ?? '')) }
}

const isInline = (el: Element) => getComputedStyle(el).display.startsWith('inline')

function findElement(els: Element[], texts: string[], key: string, cursor: number): number {
  for (let i = cursor; i < els.length; i++) {
    if (texts[i] !== key || !visible(els[i])) continue
    let best = i
    for (let k = i + 1; k < els.length && els[i].contains(els[k]); k++) if (texts[k] === key && !isInline(els[k])) best = k
    return best
  }
  const probes = key.length > 40 ? [key, key.slice(0, 40)] : [key]
  for (const probe of probes) {
    let best = -1
    for (let i = cursor; i < els.length; i++) {
      if (texts[i].length < probe.length || !texts[i].includes(probe)) continue
      if (best < 0 || texts[i].length <= texts[best].length) if (visible(els[i])) best = i
    }
    if (best >= 0) return best
  }
  return -1
}

function findImages(articleHtml: string | null, fallback: boolean): HTMLImageElement[] {
  const inArticle = new Set<string>()
  if (articleHtml) {
    const doc = new DOMParser().parseFromString(articleHtml, 'text/html')
    for (const img of doc.querySelectorAll('img')) {
      for (const v of [img.getAttribute('src'), img.getAttribute('data-src'), img.getAttribute('srcset')?.split(/\s+/)[0]]) {
        if (v) inArticle.add(new URL(v, location.href).href.split('?')[0])
      }
    }
  }
  const out: HTMLImageElement[] = []
  for (const img of document.querySelectorAll('img')) {
    const src = img.currentSrc || img.src
    if (!src || src.startsWith('data:') || !visible(img)) continue
    const r = img.getBoundingClientRect()
    if (r.width < 160 || r.height < 100 || img.naturalWidth < 160 || img.naturalHeight < 100) continue
    if (/\.svg(\?|$)/i.test(src) || /logo|icon|avatar|sprite|emoji/i.test(src)) continue
    const keys = [src, img.src, img.getAttribute('data-src') ?? ''].map((v) => v && new URL(v, location.href).href.split('?')[0])
    if (!fallback && !keys.some((k) => k && inArticle.has(k))) continue
    if (fallback && img.closest('nav, header, footer, aside')) continue
    out.push(img)
    if (out.length >= MAX_WEB_FIGURES) break
  }
  return out
}

/** 等頁面不再變動：載入完、DOM 安靜 800 ms、而且有一定的文字量（SPA 內容晚到）；最多等 10 秒 */
export function waitStable(): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now()
    let last = Date.now()
    const obs = new MutationObserver(() => (last = Date.now()))
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
    const tick = () => {
      const now = Date.now()
      const enough = (document.body?.innerText.length ?? 0) > 200
      const quiet = now - last > 800 && document.readyState !== 'loading'
      if ((quiet && enough) || now - start > 10000 || (quiet && now - start > 4000)) {
        obs.disconnect()
        resolve()
      } else setTimeout(tick, 200)
    }
    tick()
  })
}

export function extract(): { title: string; segments: Segment[] } {
  const clone = document.cloneNode(true) as Document
  let article: ReturnType<Readability['parse']> = null
  try {
    article = new Readability(clone, { charThreshold: 300 }).parse()
  } catch {
    article = null
  }
  let blocks: Block[] = []
  let fallback = false
  if (article?.content) blocks = contentBlocks(new DOMParser().parseFromString(article.content, 'text/html').body)
  if (blocks.filter((b) => b.raw.length > 1).length < 3) {
    fallback = true
    blocks = contentBlocks(
      document.body,
      (el) => visible(el) && !el.closest('nav, header, footer, aside, [role="navigation"], [aria-hidden="true"]')
    ).filter((b) => b.kind !== 'text' || b.raw.length >= 15)
  }

  const { els, texts } = collectElements()
  const segs: { el: Element; kind: Block['kind'] }[] = []
  let cursor = 0
  for (const b of blocks) {
    const key = norm(b.raw)
    if (key.length < 2) continue
    const i = findElement(els, texts, key, cursor)
    if (i < 0) continue
    const el = els[i]
    const prev = segs[segs.length - 1]
    if (prev && (prev.el === el || prev.el.contains(el) || el.contains(prev.el))) continue
    segs.push({ el, kind: b.kind })
    cursor = i + 1
  }

  const figs = findImages(article?.content ?? null, fallback)
  const all: { el: Element; kind?: Block['kind']; img?: HTMLImageElement }[] = [...segs]
  for (const img of figs) {
    const at = all.findIndex((s) => !!(img.compareDocumentPosition(s.el) & Node.DOCUMENT_POSITION_FOLLOWING))
    all.splice(at < 0 ? all.length : at, 0, { el: img, img })
  }

  mapped.clear()
  const segments: Segment[] = []
  let n = 0
  let f = 0
  for (const s of all) {
    if (s.img) {
      const id = `w-fig${++f}`
      const caption = tidy(s.img.closest('figure')?.querySelector('figcaption')?.textContent ?? '') || tidy(s.img.alt)
      mapped.set(id, { el: s.img, map: null, key: '' })
      segments.push({
        id,
        text: caption || '（圖片）',
        clauses: [],
        figure: { src: s.img.currentSrc || s.img.src, alt: caption ? `圖片說明：${caption}` : undefined }
      })
      continue
    }
    const map = buildTextMap(s.el)
    if (!map.text || (s.kind === 'text' && isNoise(map.text))) continue
    if (map.text.length > MAX_SEGMENT_CHARS && s.kind !== 'text') {
      map.text = map.text.slice(0, MAX_SEGMENT_CHARS)
      map.pos = map.pos.slice(0, MAX_SEGMENT_CHARS)
    }
    const id = `w-${++n}`
    mapped.set(id, { el: s.el, map, key: norm(map.text) })
    segments.push({ id, text: map.text, clauses: s.kind === 'text' ? clausesOf(map.text, id) : [], ...(s.kind !== 'text' ? { kind: s.kind } : {}) })
  }
  return { title: tidy(article?.title || document.title), segments }
}

/** 反白的文字涵蓋哪些段落 */
export function selectedIds(): string[] {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return []
  const r = sel.getRangeAt(0)
  return [...mapped].filter(([, m]) => r.intersectsNode(m.el)).map(([id]) => id)
}

export { MATH }
