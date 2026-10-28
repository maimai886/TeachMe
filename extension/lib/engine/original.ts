// 原文朗讀：原文本身就是講稿，不呼叫 AI。挑出要唸的段落；唸不出來的（網址、Markdown 符號）換成空白，字數不變，
// 唸到第幾個字就能直接對回原頁面的同一個位置。
import type { LectureItem, Segment } from '../shared/types'
import { speakable } from '../shared/sentences'

const PAGE_NOISE = /^(第\s*\d+\s*頁|page\s*\d+(\s*(of|\/)\s*\d+)?|\d+\s*\/\s*\d+|-\s*\d+\s*-)$/i
const META_NOISE = /^(\d[\d,]*\s*(字|words?)\s*[|｜·・]?\s*)?(\d+\s*(分钟|分鐘|min(ute)?s?)\s*)?$|^(閱讀|阅读)(時間|时间)[:：]?\s*\d+/i

/** PDF 裡每頁都出現的同一行字（頁首、頁尾、書名）：出現在 3 頁以上就當雜訊 */
function repeatedLines(segments: Segment[]): Set<string> {
  const pages = new Map<string, Set<string>>()
  for (const s of segments) {
    if (s.figure || s.text.length > 80 || !s.location) continue
    const key = s.text.replace(/\d+/g, '#').trim()
    if (!pages.has(key)) pages.set(key, new Set())
    pages.get(key)!.add(s.location)
  }
  return new Set([...pages].filter(([, p]) => p.size >= 3).map(([k]) => k))
}

export function readableSegments(segments: Segment[]): Segment[] {
  const repeated = repeatedLines(segments)
  return segments.filter((s) => {
    if (s.figure || s.kind === 'code' || s.kind === 'table') return false
    const t = s.text.trim()
    if (!/[\p{L}\p{N}]/u.test(t) || PAGE_NOISE.test(t) || META_NOISE.test(t)) return false
    return !repeated.has(s.text.replace(/\d+/g, '#').trim())
  })
}

/** 逐字朗讀的講稿：script 和原文一樣長（verbatim），位置可以直接對回原頁面 */
export function originalItems(segments: Segment[]): LectureItem[] {
  return readableSegments(segments).map((s) => ({ sourceId: s.id, script: speakable(s.text), extra: '', verbatim: true }))
}
