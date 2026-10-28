// 把 pdf.js 一頁的文字項目切成段落，同時記住段落裡每個字來自哪個文字項目的第幾個字
// （高亮時用 pdf.js 文字層的 span 位置畫）。只看座標和字級，不懂語意：標題、頁碼這類雜訊交給 AI 或原文朗讀的過濾。
import type { Segment } from '../shared/types'
import { fixCjkChars } from '../shared/text'
import { clausesOf } from '../shared/sentences'

/** 切段規則改了就加一，舊快取會自動作廢 */
export const SEGMENTER_VERSION = 4

export interface PdfTextItem {
  str: string
  transform: number[]
  height: number
  hasEOL: boolean
}

/** 段落裡第 i 個字：第幾個文字項目的第幾個字 */
export interface ItemPos {
  item: number
  off: number
}

interface Ch {
  c: string
  p: ItemPos
}

interface Line {
  chars: Ch[]
  items: number[]
  y: number
  h: number
  x: number
  eol: boolean
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/
const MAX_PARA_CHARS = 1000

export interface PageSegments {
  segments: Segment[]
  /** 每個段落的字位置表（和 segments 同順序） */
  maps: ItemPos[][]
  /** 每個文字項目屬於哪一段（-1：不屬於） */
  itemSeg: number[]
  /** 每段第一行的 y、最左邊的 x（PDF 座標） */
  tops: number[]
  lefts: number[]
}

/** 兩行接起來：英文斷字的連字號拿掉；中日韓字之間直接接；其他補一個空白 */
function joinLines(a: Ch[], b: Ch[]): Ch[] {
  if (!a.length) return b
  if (!b.length) return a
  const last = a[a.length - 1].c
  const first = b[0].c
  if (last === '-' && /[a-z]/i.test(a[a.length - 2]?.c ?? '')) return [...a.slice(0, -1), ...b]
  if (CJK.test(last) || CJK.test(first) || /\s/.test(last) || /\s/.test(first)) return [...a, ...b]
  return [...a, { c: ' ', p: a[a.length - 1].p }, ...b]
}

/** 連續空白變一個、去頭尾 */
function tidy(chars: Ch[]): Ch[] {
  const out: Ch[] = []
  for (const ch of chars) {
    const ws = /\s/.test(ch.c)
    if (ws && (!out.length || out[out.length - 1].c === ' ')) continue
    out.push(ws ? { c: ' ', p: ch.p } : ch)
  }
  while (out.length && out[out.length - 1].c === ' ') out.pop()
  return out
}

export function segmentPage(items: PdfTextItem[], page: number): PageSegments {
  const lines: Line[] = []
  let cur: Line | null = null
  items.forEach((it, i) => {
    const y = it.transform[5]
    const h = Math.abs(it.height) || Math.hypot(it.transform[2], it.transform[3]) || 10
    const chars = [...it.str].map((c, off) => ({ c, p: { item: i, off } }))
    if (!it.str.trim()) {
      if (cur) {
        cur.chars.push(...chars)
        cur.items.push(i)
        if (it.hasEOL) cur.eol = true
      }
      return
    }
    const newLine = !cur || cur.eol || Math.abs(y - cur.y) > Math.max(h, cur.h) * 0.5
    if (newLine) {
      cur = { chars, items: [i], y, h, x: it.transform[4], eol: false }
      lines.push(cur)
    } else {
      cur!.chars.push(...chars)
      cur!.items.push(i)
      cur!.h = Math.max(cur!.h, h)
    }
    if (it.hasEOL) cur!.eol = true
  })

  const paras: { chars: Ch[]; items: number[]; y: number; x: number }[] = []
  let para: { chars: Ch[]; items: number[]; y: number; x: number } | null = null
  let prev: Line | null = null
  for (const line of lines) {
    let start = !para || !prev
    if (!start && prev && para) {
      const lh = Math.max(prev.h, line.h)
      const gap = prev.y - line.y
      start = gap < -lh * 0.5 || gap > lh * 1.8 || Math.abs(line.h - prev.h) > lh * 0.25 || para.chars.length > MAX_PARA_CHARS
    }
    if (start) {
      para = { chars: [], items: [], y: line.y, x: line.x }
      paras.push(para)
    }
    para!.items.push(...line.items)
    para!.chars = joinLines(tidy(para!.chars), tidy(line.chars))
    para!.x = Math.min(para!.x, line.x)
    prev = line
  }

  const out: PageSegments = { segments: [], maps: [], itemSeg: new Array<number>(items.length).fill(-1), tops: [], lefts: [] }
  for (const p of paras) {
    const chars = tidy(p.chars)
    const text = fixCjkChars(chars.map((c) => c.c).join(''))
    if (!text || /^\d{1,4}$/.test(text)) continue
    const idx = out.segments.length
    const id = `p${page}-${idx + 1}`
    out.segments.push({ id, text, location: `第 ${page} 頁`, clauses: clausesOf(text, id) })
    out.maps.push(chars.map((c) => c.p))
    out.tops.push(p.y)
    out.lefts.push(p.x)
    for (const i of p.items) out.itemSeg[i] = idx
  }
  return out
}
