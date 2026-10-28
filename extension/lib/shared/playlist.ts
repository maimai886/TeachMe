// 解讀結果 → 從頭播到尾的播放清單。
// 全頁解讀：開場（這頁在講什麼、重點）→ 依原文順序逐段解說，圖片在它的位置講 → 收尾。
// 只解讀選取的部分：講那幾段。只解析圖片：依序講每張圖（播到時原頁捲到那張圖）。
import type { Coverage, ImageNote, Interpretation, LectureItem, RawSentence, ScriptSentence, Segment } from './types'

/** 分句 id 是 `段落id.c序號` */
const segOfClause = (id: string) => id.slice(0, id.lastIndexOf('.c'))

/**
 * 開場／收尾的句子可以引用整頁任何分句：連續引用同一段的句子合成一個播放單位，
 * 原頁的高亮就跟著它講到的段落走；沒有引用的句子不亮。
 */
export function leadItems(sentences: RawSentence[] | undefined, lead: 'intro' | 'outro', segments: Segment[]): LectureItem[] {
  const clauses = new Set(segments.flatMap((s) => s.clauses.map((c) => c.id)))
  const out: LectureItem[] = []
  let cur: { sourceId: string; script: string; sentences: ScriptSentence[] } | null = null
  for (const s of sentences ?? []) {
    const text = s.text.trim()
    if (!text) continue
    const refs = s.refs.filter((r) => clauses.has(r))
    const seg = refs.length ? segOfClause(refs[0]) : `__${lead}`
    if (!cur || cur.sourceId !== seg) {
      cur = { sourceId: seg, script: '', sentences: [] }
      out.push(cur as unknown as LectureItem)
    }
    const start = cur.script.length
    cur.script += text
    cur.sentences.push({ start, end: cur.script.length, refs: refs.filter((r) => segOfClause(r) === seg) })
  }
  return out.map((it, i) => ({ ...it, extra: '', key: `${lead}:${i}`, lead }))
}

const imageItem = (n: ImageNote): LectureItem => ({ sourceId: n.sourceId, key: `fig:${n.sourceId}`, script: n.explanation, extra: '' })

/** bodyDone：逐段解說都回來了（收尾才放進來，不然還在解讀時就會先唸到結尾） */
export function lessonPlaylist(r: Interpretation, segments: Segment[], coverage: Coverage, bodyDone: boolean): LectureItem[] {
  if (coverage === 'selection') return r.selection ?? []
  const order = new Map(segments.map((s, i) => [s.id, i]))
  const byOrder = (a: LectureItem, b: LectureItem) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0)
  const images = (r.images ?? []).map(imageItem)
  if (coverage === 'images') return images.sort(byOrder)
  const body = [...(r.items ?? []), ...images].sort(byOrder)
  return [...leadItems(r.summary?.intro, 'intro', segments), ...body, ...(bodyDone ? leadItems(r.summary?.outro, 'outro', segments) : [])]
}
