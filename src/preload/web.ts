// 注入到網頁裡的腳本（WebContentsView 的 preload，跑在隔離環境，不影響網頁自己的 JS）。
// 1. 抽正文：Readability 找出正文段落，再用文字對回原頁面的 DOM 節點，每段一個 sourceId
// 2. 高亮：在對到的節點加 data 屬性，用背景色和 box-shadow 標出來（都不影響排版），捲到畫面中間
import { ipcRenderer } from 'electron'
import { Readability } from '@mozilla/readability'
import type { Segment, WebExtract } from '@shared/types'
import { fixCjkChars } from '@shared/text'

const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption, dd, dt, td, th'
/** 整塊當一個單位的內容：程式碼、表格（裡面的段落不再拆開） */
const UNIT = 'pre, table'
/** 數學公式（KaTeX、MathJax、MathML） */
const MATH = '.katex, .katex-display, mjx-container, .MathJax, math'
const MAX_UNIT_CHARS = 1500

/** 字數統計、閱讀時間（docsify 字數外掛的「14872 字 | 38 分钟」、部落格的「閱讀時間 4 分鐘」） */
const META_RE = /^(\d[\d,]*\s*(字|words?)\s*[|｜·・]?\s*)?(\d+\s*(分钟|分鐘|min(ute)?s?)(\s*read)?)?$|^(閱讀|阅读|reading)\s*(時間|时间|time)?[:：]?\s*\d+/i
/** 只有日期 */
const DATE_RE = /^(published|updated|發佈|發布|发布|更新|發表|日期)?[:：\s]*\d{4}\s*[-/年.]\s*\d{1,2}(\s*[-/月.]\s*\d{1,2}\s*日?)?/i
/** 作者列 */
const AUTHOR_RE = /^(作者|撰文|文\s*[／/]|記者|记者|by\s)/i
/** 分享、導覽、互動按鈕 */
const UI_RE = /^(分享|share|tweet|讚|赞|收藏|列印|打印|點擊|点击|上一[篇章頁页节]|下一[篇章頁页节]|返回|回到頂部|回到顶部|目錄|目录|評論|评论|留言|登入|登录|訂閱|订阅|💬)/i

/** 是不是雜訊（只看短的區塊，長段落不會被誤刪） */
function isNoise(text: string): boolean {
  const t = text.trim()
  if (!t) return true
  if (META_RE.test(t)) return true
  if (t.length <= 40 && (DATE_RE.test(t) || AUTHOR_RE.test(t))) return true
  if (t.length <= 16 && UI_RE.test(t)) return true
  return false
}

/** 唸出來的文字：公式換成「（公式）」，其他保持原文 */
function spokenText(el: Element): string {
  if (!el.querySelector(MATH)) return tidy(el.textContent ?? '')
  const copy = el.cloneNode(true) as Element
  for (const m of copy.querySelectorAll(MATH)) {
    if (m.parentElement?.closest(MATH)) continue
    m.replaceWith(copy.ownerDocument.createTextNode('（公式）'))
  }
  return tidy(copy.textContent ?? '')
}

interface Block {
  /** 用來對回原頁面的文字（原樣） */
  raw: string
  /** 唸／送給 AI 的文字 */
  text: string
  kind: 'text' | 'code' | 'table'
}

/** 正文的區塊：一般段落取最內層；程式碼、表格整塊一個 */
function contentBlocks(root: ParentNode, keep: (el: Element) => boolean = () => true): Block[] {
  const out: Block[] = []
  for (const el of root.querySelectorAll(`${BLOCK}, ${UNIT}`)) {
    if (!keep(el)) continue
    const unit = el.matches(UNIT)
    if (unit) {
      if (el.parentElement?.closest(UNIT)) continue
      const kind = el.matches('pre') ? 'code' : 'table'
      const raw = tidy(el.textContent ?? '')
      const text =
        kind === 'table'
          ? [...el.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => tidy(c.textContent ?? '')).join(' | ')).join('\n')
          : (el.textContent ?? '').trim()
      out.push({ raw, text: text.slice(0, MAX_UNIT_CHARS), kind })
      continue
    }
    if (el.closest(UNIT) || el.querySelector(BLOCK)) continue
    const raw = tidy(el.textContent ?? '')
    if (isNoise(raw)) continue
    out.push({ raw, text: spokenText(el), kind: 'text' })
  }
  return out
}
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'SELECT', 'TEXTAREA'])
const STYLE_ID = 'teachme-highlight-style'
const HL_ATTR = 'data-teachme-hl'
const SEG_ATTR = 'data-teachme-seg'
const MAX_SEGMENT_CHARS = 1200

const norm = (s: string) => s.replace(/\s+/g, '')
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

interface Mapped {
  el: Element
  key: string
}
let mapped = new Map<string, Mapped>()
let current: string | null = null

/** 等頁面不再變動：載入完、DOM 安靜 800 ms、而且有一定的文字量（SPA 內容晚到）；最多等 12 秒 */
function waitStable(): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now()
    let last = Date.now()
    const obs = new MutationObserver(() => {
      last = Date.now()
    })
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
    const tick = () => {
      const now = Date.now()
      const enoughText = (document.body?.innerText.length ?? 0) > 200
      const quiet = now - last > 800 && document.readyState !== 'loading'
      if ((quiet && enoughText) || now - start > 12000 || (quiet && now - start > 5000)) {
        obs.disconnect()
        resolve()
      } else setTimeout(tick, 200)
    }
    tick()
  })
}

const visible = (el: Element) => el.getClientRects().length > 0
const isInline = (el: Element) => getComputedStyle(el).display.startsWith('inline')

/** 原頁面所有可能的節點，依文件順序；文字算一次存起來 */
function collectElements(): { els: Element[]; texts: string[] } {
  const els: Element[] = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (SKIP.has((n as Element).tagName.toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walker.nextNode(); n; n = walker.nextNode()) els.push(n as Element)
  return { els, texts: els.map((e) => norm(e.textContent ?? '')) }
}

/** 在 cursor 之後找文字等於 key 的節點（取最深的那層）；找不到就找包含 key、文字最短的節點 */
function findElement(els: Element[], texts: string[], key: string, cursor: number): number {
  for (let i = cursor; i < els.length; i++) {
    if (texts[i] !== key || !visible(els[i])) continue
    let best = i
    // 往下找同樣文字的子節點，但停在區塊層級（不要只亮 <strong> 這種行內元素）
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

const MAX_WEB_FIGURES = 20

/** 正文裡夠大、看得到的圖片（略過圖示和小圖） */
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

function extract(): WebExtract {
  const clone = document.cloneNode(true) as Document
  const article = new Readability(clone, { charThreshold: 300 }).parse()
  let blocks: Block[] = []
  let fallback = false
  if (article?.content) {
    const doc = new DOMParser().parseFromString(article.content, 'text/html')
    blocks = contentBlocks(doc.body)
  }
  if (blocks.filter((b) => b.raw.length > 1).length < 3) {
    // 找不到正文：改用整頁看得到的段落（略過導覽列、頁尾這些）
    fallback = true
    blocks = contentBlocks(
      document.body,
      (el) => visible(el) && !el.closest('nav, header, footer, aside, [role="navigation"], [aria-hidden="true"]')
    ).filter((b) => b.kind !== 'text' || b.raw.length >= 15)
  }

  const { els, texts } = collectElements()
  for (const el of document.querySelectorAll(`[${SEG_ATTR}]`)) el.removeAttribute(SEG_ATTR)
  const segs: { el: Element; text: string; kind: Block['kind'] }[] = []
  let cursor = 0
  for (const b of blocks) {
    const key = norm(b.raw)
    if (key.length < 2) continue
    const i = findElement(els, texts, key, cursor)
    if (i < 0) continue
    const el = els[i]
    const prev = segs[segs.length - 1]
    // 好幾段對到同一個節點（例如用 <br> 分段的 div）：併成一段，高亮才不會重疊
    if (prev && prev.el === el) {
      if (prev.kind === b.kind && prev.text.length + b.text.length < MAX_SEGMENT_CHARS) prev.text += `\n${b.text}`
      continue
    }
    if (prev && (prev.el.contains(el) || el.contains(prev.el))) continue
    segs.push({ el, text: b.text, kind: b.kind })
    cursor = i + 1
  }

  // 正文裡的圖：Readability 留下來的 <img> 才算（廣告、頭像、圖示不算），依文件順序插進段落之間
  const figs = findImages(article?.content ?? null, fallback)
  const all: { el: Element; text: string; kind?: Block['kind']; img?: HTMLImageElement }[] = [...segs]
  for (const img of figs) {
    const at = all.findIndex((s) => !!(img.compareDocumentPosition(s.el) & Node.DOCUMENT_POSITION_FOLLOWING))
    const caption = tidy(img.closest('figure')?.querySelector('figcaption')?.textContent ?? '')
    all.splice(at < 0 ? all.length : at, 0, { el: img, text: caption || tidy(img.alt) || '（圖片）', img })
  }

  mapped = new Map()
  let n = 0
  let f = 0
  const segments: Segment[] = all.map((s) => {
    const id = s.img ? `w-fig${++f}` : `w-${++n}`
    s.el.setAttribute(SEG_ATTR, id)
    mapped.set(id, { el: s.el, key: s.img ? '' : norm(s.el.textContent ?? '') })
    if (!s.img) return { id, text: fixCjkChars(s.text), ...(s.kind && s.kind !== 'text' ? { kind: s.kind } : {}) }
    return { id, text: fixCjkChars(s.text), figure: { src: s.img.currentSrc || s.img.src, alt: s.text !== '（圖片）' ? `圖片說明：${s.text}` : undefined } }
  })
  return { title: tidy(article?.title || document.title), segments, fallback }
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  // 只用背景色和 box-shadow：都不佔空間，不會推動排版
  style.textContent = `[${HL_ATTR}]{background-color:rgba(255,212,0,.36)!important;box-shadow:0 0 0 .3em rgba(255,212,0,.36)!important;border-radius:3px!important;transition:background-color .25s,box-shadow .25s!important}img[${HL_ATTR}]{outline:4px solid rgba(255,190,0,.9)!important;outline-offset:3px!important}`
  ;(document.head ?? document.documentElement).append(style)
}

/** SPA 重畫後節點可能被換掉：用文字再找一次 */
function resolve(id: string): Element | null {
  const m = mapped.get(id)
  if (!m) return null
  if (m.el.isConnected) return m.el
  const tagged = document.querySelector(`[${SEG_ATTR}="${id}"]`)
  if (tagged) return (m.el = tagged)
  if (!m.key) return null
  const { els, texts } = collectElements()
  const i = findElement(els, texts, m.key, 0)
  if (i < 0) return null
  m.el = els[i]
  m.el.setAttribute(SEG_ATTR, id)
  return m.el
}

function highlight(id: string | null, scroll = true): void {
  for (const el of document.querySelectorAll(`[${HL_ATTR}]`)) el.removeAttribute(HL_ATTR)
  current = id
  if (!id) return
  const el = resolve(id)
  if (!el) return
  ensureStyle()
  el.setAttribute(HL_ATTR, '')
  if (scroll) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

ipcRenderer.on('tm:web:extract', async (_e, seq: number) => {
  try {
    await waitStable()
    const keep = current
    highlight(null)
    const result = extract()
    // 同一頁重抓、段落沒變時畫面會沿用目前的課：把高亮補回去（不再捲動）
    if (keep && mapped.has(keep)) highlight(keep, false)
    ipcRenderer.send('tm:web:extracted', seq, result)
  } catch (err) {
    ipcRenderer.send('tm:web:extracted', seq, { error: `抽正文失敗：${err instanceof Error ? err.message : String(err)}` })
  }
})

ipcRenderer.on('tm:web:highlight', (_e, id: string | null) => highlight(id))
