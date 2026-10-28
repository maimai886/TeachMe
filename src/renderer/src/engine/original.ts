// 原文朗讀：原文本身就是講稿。這裡挑出要唸的段落、把唸不出來的東西（網址、程式符號）拿掉，不呼叫 AI。
import type { LectureItem, Segment } from '@shared/types'

/** 只有頁碼、「第 3 頁」「Page 3 of 10」這種雜訊 */
const PAGE_NOISE = /^(第\s*\d+\s*頁|page\s*\d+(\s*(of|\/)\s*\d+)?|\d+\s*\/\s*\d+|-\s*\d+\s*-)$/i
/** 字數統計、閱讀時間（docsify 的字數外掛、部落格的「閱讀時間 4 分鐘」） */
const META_NOISE = /^(\d[\d,]*\s*(字|words?)\s*[|｜·・]?\s*)?(\d+\s*(分钟|分鐘|min(ute)?s?)\s*)?$|^(閱讀|阅读)(時間|时间)[:：]?\s*\d+/i

/** 把一段文字整理成唸得出來的樣子：網址、Markdown 符號拿掉，其他保持原文 */
export function speakable(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/www\.\S+/g, '')
    .replace(/[`*_#>|]{1,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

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

/** 要唸的段落（原文朗讀＋難懂處補充時，也把這些交給 AI 寫補充） */
export function readableSegments(segments: Segment[]): Segment[] {
  const repeated = repeatedLines(segments)
  const out: Segment[] = []
  for (const s of segments) {
    if (s.figure || s.kind === 'code' || s.kind === 'table') continue
    const text = speakable(s.text)
    if (!/[\p{L}\p{N}]/u.test(text)) continue
    if (PAGE_NOISE.test(text) || META_NOISE.test(text)) continue
    if (repeated.has(s.text.replace(/\d+/g, '#').trim())) continue
    out.push({ ...s, text })
  }
  return out
}

/** 逐字朗讀的講稿：每段的 script 就是整理過的原文 */
export function originalItems(segments: Segment[]): LectureItem[] {
  return readableSegments(segments).map((s) => ({ sourceId: s.id, script: s.text, extra: '' }))
}
