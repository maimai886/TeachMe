// 把 pdf.js 一頁的文字項目切成段落。只看座標和字級，不懂語意：標題、頁碼這類雜訊交給 Claude 略過。
import type { Segment } from '../shared/types'
import { fixCjkChars } from '../shared/text'
import { clausesOf } from '../shared/sentences'

/** 切段規則改了就加一，舊快取會自動作廢（docKey 會變） */
export const SEGMENTER_VERSION = 3

export interface PdfTextItem {
  str: string
  transform: number[]
  height: number
  hasEOL: boolean
}

interface Line {
  items: number[]
  text: string
  y: number
  h: number
  eol: boolean
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/
const MAX_PARA_CHARS = 1000

function joinText(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  const last = a[a.length - 1]
  const first = b[0]
  if (last === '-' && /[a-z]/i.test(a[a.length - 2] ?? '')) return a.slice(0, -1) + b
  if (CJK.test(last) || CJK.test(first) || /\s/.test(last) || /\s/.test(first)) return a + b
  return `${a} ${b}`
}

/**
 * @param items 這一頁有 str 的文字項目（順序要和 pdf.js TextLayer 的 textDivs 一致）
 * @returns segments、每個項目屬於哪一段（-1 表示不屬於任何段落）、每段第一行的 y（PDF 座標，往上增加）和最左邊的 x
 */
export function segmentPage(
  items: PdfTextItem[],
  page: number
): { segments: Segment[]; itemSeg: number[]; tops: number[]; lefts: number[] } {
  const lines: Line[] = []
  let cur: Line | null = null
  items.forEach((it, i) => {
    const y = it.transform[5]
    const h = Math.abs(it.height) || Math.hypot(it.transform[2], it.transform[3]) || 10
    if (!it.str.trim()) {
      if (cur) {
        cur.items.push(i)
        if (it.hasEOL) cur.eol = true
      }
      return
    }
    const newLine = !cur || cur.eol || Math.abs(y - cur.y) > Math.max(h, cur.h) * 0.5
    if (newLine) {
      cur = { items: [i], text: it.str, y, h, eol: false }
      lines.push(cur)
    } else {
      cur!.items.push(i)
      cur!.text += it.str
      cur!.h = Math.max(cur!.h, h)
    }
    if (it.hasEOL) cur!.eol = true
  })

  const paras: { items: number[]; text: string; y: number }[] = []
  let para: { items: number[]; text: string; y: number } | null = null
  let prev: Line | null = null
  for (const line of lines) {
    let start = !para || !prev
    if (!start && prev && para) {
      const lh = Math.max(prev.h, line.h)
      const gap = prev.y - line.y // PDF 的 y 往上增加；下一行在下面時 gap 為正
      start =
        gap < -lh * 0.5 || // 往上跳：換欄或另一個區塊
        gap > lh * 1.8 || // 行距明顯變大：段落間空行
        Math.abs(line.h - prev.h) > lh * 0.25 || // 字級改變：標題和內文分開
        para.text.length > MAX_PARA_CHARS
    }
    if (start) {
      para = { items: [], text: '', y: line.y }
      paras.push(para)
    }
    para!.items.push(...line.items)
    para!.text = joinText(para!.text, line.text.trim())
    prev = line
  }

  const segments: Segment[] = []
  const tops: number[] = []
  const lefts: number[] = []
  const itemSeg = new Array<number>(items.length).fill(-1)
  for (const p of paras) {
    const text = fixCjkChars(p.text.replace(/\s+/g, ' ').trim())
    if (!text || /^\d{1,4}$/.test(text)) continue // 空段、單獨的頁碼
    const idx = segments.length
    const id = `p${page}-${idx + 1}`
    segments.push({ id, text, location: `第 ${page} 頁`, clauses: clausesOf(text, id) })
    tops.push(p.y)
    lefts.push(Math.min(...p.items.map((i) => items[i].transform[4])))
    for (const i of p.items) itemSeg[i] = idx
  }
  return { segments, itemSeg, tops, lefts }
}
