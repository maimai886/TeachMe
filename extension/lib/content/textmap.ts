// 把一個元素的文字整理成段落文字，並記住每個字在頁面上是哪個文字節點的第幾個字，
// 之後任何一段字的位置都能變回 DOM Range（高亮、點擊對位都靠這個），不需要改動網頁的 DOM。
import { fixCjkChars } from '../shared/text'

export interface Pos {
  node: Text
  offset: number
}

export interface TextMap {
  text: string
  /** pos[i]：第 i 個字在頁面上的位置 */
  pos: Pos[]
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'SELECT', 'TEXTAREA', 'BUTTON'])
/** 數學公式（KaTeX、MathJax、MathML）：字本身唸不出來，換成「（公式）」 */
export const MATH = '.katex, .katex-display, mjx-container, .MathJax, math'
const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/
const FORMULA = '（公式）'

function hidden(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true' && !el.matches(MATH)) return true
  const s = getComputedStyle(el)
  return s.display === 'none' || s.visibility === 'hidden'
}

/** 整理文字：連續空白（含換行、<br>）變成一個空白，中日韓字之間的空白拿掉，前後空白去掉 */
export function buildTextMap(root: Element): TextMap {
  let text = ''
  const pos: Pos[] = []
  let pending: Pos | null = null // 還沒決定要不要輸出的空白

  const emit = (c: string, p: Pos) => {
    if (pending && text && !(CJK.test(text[text.length - 1]) && CJK.test(c))) {
      text += ' '
      pos.push(pending)
    }
    pending = null
    text += c
    pos.push(p)
  }
  const space = (p: Pos) => {
    if (!pending) pending = p
  }

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node as Text
      const data = t.data
      for (let i = 0; i < data.length; i++) {
        const c = data[i]
        if (/\s| /.test(c)) space({ node: t, offset: i })
        else emit(c, { node: t, offset: i })
      }
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as Element
    if (SKIP.has(el.tagName.toUpperCase()) || hidden(el)) return
    if (el.matches(MATH)) {
      // 公式：每個字都對到公式的第一個文字節點（高亮時整個公式一起亮）
      const first = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text | null
      if (first) {
        if (text) space({ node: first, offset: 0 })
        for (const c of FORMULA) emit(c, { node: first, offset: 0 })
        space({ node: first, offset: 0 })
      }
      return
    }
    if (el.tagName === 'BR') {
      const anchor = pos[pos.length - 1]
      if (anchor) space(anchor)
      return
    }
    for (const child of el.childNodes) walk(child)
  }
  walk(root)
  return { text: fixCjkChars(text), pos }
}

/** 段落文字的 [start, end) 變成頁面上的 Range */
export function rangeOf(map: TextMap, start: number, end: number): Range | null {
  if (!map.pos.length) return null
  const s = map.pos[Math.max(0, Math.min(start, map.pos.length - 1))]
  const e = map.pos[Math.max(0, Math.min(end - 1, map.pos.length - 1))]
  if (!s || !e || !s.node.isConnected || !e.node.isConnected) return null
  const r = document.createRange()
  try {
    r.setStart(s.node, s.offset)
    r.setEnd(e.node, Math.min(e.node.length, e.offset + 1))
  } catch {
    return null
  }
  return r
}

/** 頁面上的一個點（文字節點＋位置）在段落文字的第幾個字 */
export function indexOf(map: TextMap, node: Node, offset: number): number {
  let best = -1
  for (let i = 0; i < map.pos.length; i++) {
    const p = map.pos[i]
    if (p.node === node) {
      best = i
      if (p.offset >= offset) return i
    }
  }
  return Math.max(0, best)
}
