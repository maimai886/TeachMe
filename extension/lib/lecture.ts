// 解讀的提示詞和流程。每個範圍有自己固定的 JSON 格式：
// - 全頁講稿的開場和重點：{ intro[{ text, refs[] }], points[], conclusion, outro[{ text, refs[] }] }
//   （逐段解說和圖片解說接在開場後面，shared/playlist.ts 組成從頭播到尾的清單）
// - 逐段解說（和「只解讀選取的部分」）：每段 { sourceId, sentences[{ text, refs[] }], extra }，refs 只能引用原文分句 id
// - 圖片解析：每張圖 { sourceId, title, explanation }
// 共同規則不帶人設；口吻只從選到的風格（shared/styles.ts）加進來。
import type { AskRequest, ImageNote, LectureItem, PageSummary, RawSentence, ScriptSentence, Segment } from './shared/types'
import { DETAILS, stylePrompt, type LessonOptions } from './shared/styles'
import { fixCjkChars } from './shared/text'
import type { PreparedImage } from './images'
import { runJson, runText, type Part, type ResolvedTask } from './llm'

/** 每批送出的原文字數上限 */
const CHUNK_CHARS = 5000
const MAX_FIGURES_PER_CHUNK = 6
/** 全頁重點最多讀多少字（太長的文件取每段開頭） */
const SUMMARY_MAX_CHARS = 40000

const COMMON = `- 用繁體中文（台灣用語）、口語、好聽懂；要唸出來，所以不要 Markdown、條列符號、表情符號、網址；數字、符號、公式寫成唸得出來的樣子。
- 不要自己加人設，口吻只照使用者訊息裡的說明；不打招呼、不寒暄、不說客套的結語。
- 頁碼、頁首頁尾、字數統計、閱讀時間、作者和日期、分享按鈕、目錄、參考文獻清單這類雜訊略過。`

const PARAGRAPHS_SYSTEM = `你的工作是把文件逐段轉成要唸出來的解說。聽的人一邊聽一邊看原文，唸到哪一句，原文對應的分句就會亮起來。

輸入格式：每段開頭是 [段落 id]，段落裡的每一小句前面有 ⟨分句 id⟩。

規則：
${COMMON}
- 依原文順序，每個值得講的段落產生一筆，sourceId 必須是輸入裡的段落 id。很短的標題可以和下一段一起講（用下一段的 id）。
- 用自己的話把意思講清楚，不要逐字唸原文。sentences 是一句一句的解說；每句的 refs 列出這句在講的原文分句 id（只能用輸入裡出現的分句 id，可以多個；如果這句是原文沒有的補充，refs 給空陣列）。
- 標成 [程式碼] 的段落不要唸程式碼，用一兩句說明它在做什麼；標成 [表格] 的講重點，不要逐格唸。
- extra 是補充：原文沒寫、但真的有助理解的背景或例子，1 到 2 句；沒有真的需要就給空字串，大部分段落應該是空的。
- 每一段要自然接上前一段，聽起來是連續的解說；不要用「這一段」「這段在講」「接下來我們看」「首先」「文章提到」這種固定句型開頭，相鄰幾段的第一句不要同樣的開頭。`

const SUMMARY_SYSTEM = `你的工作是幫一整頁內容寫全頁講解的開場和收尾。之後會依原文順序逐段講解，所以開場只講全貌，不要逐段細講。聽的人一邊聽一邊看原文，唸到哪一句，原文對應的分句就會亮起來。

輸入格式：每段開頭是 [段落 id]，段落裡的每一小句前面有 ⟨分句 id⟩。

規則：
${COMMON}
- intro 是開場，3 到 6 句，唸出來的講稿：這頁在講什麼、為什麼值得聽、有哪幾個重點，聽完知道等一下會聽到什麼。每句的 refs 列出這句在講的原文分句 id（只能用輸入裡出現的分句 id，挑最能代表的一兩個；總括全頁的句子 refs 給空陣列）。
- points 是 3 到 7 個重點，每個一到兩句，照重要性排列（顯示成清單，不會唸）；conclusion 是一句總結。
- outro 是收尾，1 到 2 句，在逐段講完之後唸：把重點收起來，不要說「謝謝收聽」這類客套話。refs 同上，通常給空陣列。
- 只根據原文，不要加原文沒有的資訊。`

const IMAGES_SYSTEM = `你的工作是說明頁面上的圖片和圖表，會被唸出來。訊息裡附了每張圖的畫面（PDF 是整頁畫面，會告訴你圖在頁面上的位置），以及圖旁邊的文字。
規則：
${COMMON}
- 每張圖一筆，sourceId 用那張圖的 id。title 是很短的標題（10 個字以內），explanation 用 2 到 5 句說明它在表達什麼：主角、重要的數字或趨勢、想說明的觀念、和前後文的關係。
- 只是裝飾的圖（logo、背景照片、分隔圖案）、看不清楚的就略過，不要列出。`

const sentenceSchema = {
  type: 'object',
  properties: { text: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } } },
  required: ['text', 'refs'],
  additionalProperties: false
}
const PARAGRAPHS_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { sourceId: { type: 'string' }, sentences: { type: 'array', items: sentenceSchema }, extra: { type: 'string' } },
        required: ['sourceId', 'sentences', 'extra'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
}
const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    intro: { type: 'array', items: sentenceSchema },
    points: { type: 'array', items: { type: 'string' } },
    conclusion: { type: 'string' },
    outro: { type: 'array', items: sentenceSchema }
  },
  required: ['intro', 'points', 'conclusion', 'outro'],
  additionalProperties: false
}
const IMAGES_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { sourceId: { type: 'string' }, title: { type: 'string' }, explanation: { type: 'string' } },
        required: ['sourceId', 'title', 'explanation'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
}

const guideText = (o: LessonOptions) => [stylePrompt(o), DETAILS.find((d) => d.id === o.detail)?.prompt ?? ''].join('\n')
const KIND_TAG = { code: ' [程式碼]', table: ' [表格]' } as const

/** 段落送給 AI 的樣子：每個分句前面標上 ⟨分句 id⟩ */
function formatWithClauses(s: Segment): string {
  const head = `[${s.id}]${s.kind && s.kind !== 'text' ? KIND_TAG[s.kind] : ''}`
  if (!s.clauses.length) return `${head}\n${s.text}`
  return `${head}\n${s.clauses.map((c) => `⟨${c.id}⟩${s.text.slice(c.start, c.end).trim()}`).join('')}`
}

const plain = (s: Segment) => `[${s.id}]${s.location ? `（${s.location}）` : ''}\n${s.text}`
const pct = (n: number) => `${Math.round(n * 100)}%`

/** 文字段落分批（圖片另外處理） */
export function chunkText(segments: Segment[]): Segment[][] {
  const chunks: Segment[][] = []
  let cur: Segment[] = []
  let size = 0
  for (const s of segments) {
    if (cur.length && size + s.text.length > CHUNK_CHARS) {
      chunks.push(cur)
      cur = []
      size = 0
    }
    cur.push(s)
    size += s.text.length
  }
  if (cur.length) chunks.push(cur)
  return chunks
}

export function chunkFigures(figs: Segment[]): Segment[][] {
  const out: Segment[][] = []
  for (let i = 0; i < figs.length; i += MAX_FIGURES_PER_CHUNK) out.push(figs.slice(i, i + MAX_FIGURES_PER_CHUNK))
  return out
}

/** AI 回來的句子轉成播放單位：script 是句子接起來，sentences 記每句的位置和對應的原文分句 */
function toItem(seg: Segment, raw: { sentences?: { text: string; refs?: string[] }[]; extra?: string }): LectureItem | null {
  const valid = new Set(seg.clauses.map((c) => c.id))
  let script = ''
  const sentences: ScriptSentence[] = []
  for (const s of raw.sentences ?? []) {
    const text = fixCjkChars(String(s?.text ?? '').trim())
    if (!text) continue
    const start = script.length
    script += text
    sentences.push({ start, end: script.length, refs: (s.refs ?? []).filter((r) => valid.has(r)) })
  }
  if (!script) return null
  return { sourceId: seg.id, script, extra: fixCjkChars(raw.extra ?? ''), sentences }
}

export async function explainParagraphs(opts: {
  llm: ResolvedTask | null
  fake: boolean
  title: string
  chunk: Segment[]
  previous: Segment[]
  isFirst: boolean
  /** 全頁講解：前面已經有開場介紹過全頁，第一段不要再重複介紹 */
  afterIntro?: boolean
  options: LessonOptions
  signal: AbortSignal
}): Promise<LectureItem[]> {
  const byId = new Map(opts.chunk.map((s) => [s.id, s]))
  if (opts.fake) return fakeParagraphs(opts.chunk)
  if (!opts.llm) throw new Error('還沒設定 AI 來源')
  const text = [
    `文件標題：${opts.title}`,
    guideText(opts.options),
    opts.previous.length ? `前文（已經講過，只供參考）：\n${opts.previous.map(plain).join('\n\n')}` : '',
    `${opts.isFirst ? (opts.afterIntro ? '這是文件的開頭。前面已經有一段開場介紹過全頁在講什麼，直接從第一段講起，不要再介紹全文。' : '這是文件的開頭。') : '這是文件中間的一部分，直接接著前文講。'}請為以下段落產生解說：\n\n${opts.chunk.map(formatWithClauses).join('\n\n')}`
  ]
    .filter(Boolean)
    .join('\n\n')
  const { data } = await runJson<{ items: { sourceId: string; sentences: { text: string; refs: string[] }[]; extra: string }[] }>(opts.llm, {
    system: PARAGRAPHS_SYSTEM,
    messages: [{ role: 'user', parts: [{ type: 'text', text }] }],
    schema: PARAGRAPHS_SCHEMA,
    maxTokens: 32000,
    effort: 'medium',
    signal: opts.signal
  })
  const out: LectureItem[] = []
  for (const raw of Array.isArray(data?.items) ? data.items : []) {
    const seg = raw && byId.get(raw.sourceId)
    const item = seg && toItem(seg, raw)
    if (item) out.push(item)
  }
  return out
}

export async function summarize(opts: {
  llm: ResolvedTask | null
  fake: boolean
  title: string
  segments: Segment[]
  options: LessonOptions
  signal: AbortSignal
}): Promise<PageSummary> {
  if (opts.fake) {
    await new Promise((r) => setTimeout(r, 400))
    const first = opts.segments.find((s) => s.clauses.length)
    return {
      intro: [
        { text: '（測試模式）這裡是全頁講解的開場，說明這頁在講什麼。', refs: [] },
        { text: '（測試模式）開場的第二句，引用第一段。', refs: first ? [first.clauses[0].id] : [] }
      ],
      points: opts.segments.slice(0, 3).map((s) => `（測試模式）${s.text.slice(0, 30)}`),
      conclusion: '（測試模式）這裡會是一句總結。',
      outro: [{ text: '（測試模式）這裡是收尾。', refs: [] }]
    }
  }
  if (!opts.llm) throw new Error('還沒設定 AI 來源')
  // 太長的文件每段只取開頭幾個分句
  const total = opts.segments.reduce((n, s) => n + s.text.length, 0)
  const per = total > SUMMARY_MAX_CHARS ? Math.max(80, Math.floor(SUMMARY_MAX_CHARS / opts.segments.length)) : Infinity
  const body = opts.segments
    .map((s) => {
      if (s.text.length <= per) return formatWithClauses(s)
      const kept = s.clauses.filter((c) => c.start < per)
      return formatWithClauses({ ...s, clauses: kept.length ? kept : s.clauses.slice(0, 1) }) + '…'
    })
    .join('\n\n')
  const { data } = await runJson<PageSummary>(opts.llm, {
    system: SUMMARY_SYSTEM,
    messages: [{ role: 'user', parts: [{ type: 'text', text: `文件標題：${opts.title}\n${stylePrompt(opts.options)}\n\n原文：\n\n${body}` }] }],
    schema: SUMMARY_SCHEMA,
    maxTokens: 4000,
    effort: 'medium',
    signal: opts.signal
  })
  const said = (list: unknown): RawSentence[] =>
    (Array.isArray(list) ? list : [])
      .map((x: { text?: unknown; refs?: unknown }) => ({
        text: fixCjkChars(String(x?.text ?? '').trim()),
        refs: Array.isArray(x?.refs) ? x.refs.map(String) : []
      }))
      .filter((x) => x.text)
  return {
    intro: said(data?.intro),
    points: (Array.isArray(data?.points) ? data.points : []).map((p) => fixCjkChars(String(p))).filter(Boolean),
    conclusion: fixCjkChars(String(data?.conclusion ?? '')),
    outro: said(data?.outro)
  }
}

const imageKeyOf = (s: Segment) => s.figure?.imageKey ?? s.figure?.src

export async function explainImages(opts: {
  llm: ResolvedTask | null
  fake: boolean
  title: string
  figures: Segment[]
  /** 每張圖前後的文字，幫助理解 */
  context: Map<string, string>
  images: Map<string, PreparedImage>
  options: LessonOptions
  signal: AbortSignal
}): Promise<{ notes: ImageNote[]; imagesDropped: boolean }> {
  const figs = opts.figures.filter((s) => opts.images.has(imageKeyOf(s) ?? ''))
  if (!figs.length) return { notes: [], imagesDropped: false }
  if (opts.fake) {
    return {
      notes: figs.map((s) => {
        const img = opts.images.get(imageKeyOf(s)!)!
        return { sourceId: s.id, title: '（測試模式）圖片', explanation: `測試模式收到這張圖，大小 ${img.width || '?'} 乘 ${img.height || '?'}。正式使用時由 AI 說明。` }
      }),
      imagesDropped: false
    }
  }
  if (!opts.llm) throw new Error('還沒設定 AI 來源')
  const parts: Part[] = []
  const seen = new Set<string>()
  for (const s of figs) {
    const key = imageKeyOf(s)!
    if (seen.has(key)) continue
    seen.add(key)
    const ids = figs.filter((o) => imageKeyOf(o) === key).map((o) => o.id)
    parts.push({ type: 'text', text: s.figure?.imageKey ? `${s.location ?? ''}的整頁畫面，含圖 ${ids.join('、')}：` : `圖 ${ids.join('、')}：` })
    const img = opts.images.get(key)!
    parts.push({ type: 'image', mediaType: img.mediaType, data: img.data })
  }
  const list = figs
    .map((s) => {
      const where = s.figure?.box ? `位置：頁面由上往下 ${pct(s.figure.box.y0)}–${pct(s.figure.box.y1)}、由左往右 ${pct(s.figure.box.x0)}–${pct(s.figure.box.x1)}` : ''
      return `[${s.id}] ${s.figure?.alt ?? ''} ${where}\n旁邊的文字：${opts.context.get(s.id) ?? '（無）'}`
    })
    .join('\n\n')
  parts.push({ type: 'text', text: `文件標題：${opts.title}\n${stylePrompt(opts.options)}\n\n要說明的圖：\n\n${list}` })
  const { data, imagesDropped } = await runJson<{ items: ImageNote[] }>(opts.llm, {
    system: IMAGES_SYSTEM,
    messages: [{ role: 'user', parts }],
    schema: IMAGES_SCHEMA,
    maxTokens: 8000,
    effort: 'medium',
    signal: opts.signal
  })
  if (imagesDropped) return { notes: [], imagesDropped }
  const valid = new Set(figs.map((s) => s.id))
  const notes = (Array.isArray(data?.items) ? data.items : [])
    .filter((n) => n && valid.has(n.sourceId) && n.explanation)
    .map((n) => ({ sourceId: n.sourceId, title: fixCjkChars(n.title ?? ''), explanation: fixCjkChars(n.explanation) }))
  return { notes, imagesDropped }
}

const ASK_SYSTEM = `使用者正在聽一份文件，按了暫停問一個問題。根據目前的段落和前後文回答。
- 用繁體中文（台灣用語）、口語；答案會被唸出來，所以不要 Markdown、條列符號、表情符號、網址。
- 簡短：通常 2 到 5 句，最多 200 字。直接回答，不寒暄。
- 圖片裡的內容看「剛剛唸過的講解」裡的圖片解說；原文和講解都沒提到的可以用一般知識回答，但要說清楚那是補充；不知道就說不確定。
- 口吻照下面的說明。`

export async function answerQuestion(llm: ResolvedTask | null, fake: boolean, req: AskRequest): Promise<string> {
  if (fake) return `（測試模式）這裡會是 AI 對「${req.question}」的回答。`
  if (!llm) throw new Error('還沒設定 AI 來源')
  const ctx = [
    `文件標題：${req.title}`,
    req.before.length ? `前文：\n${req.before.map(plain).join('\n\n')}` : '',
    req.recent?.length ? `剛剛唸過的講解（包含圖片解說）：\n${req.recent.join('\n')}` : '',
    `目前段落：\n${plain(req.current.segment)}`,
    req.current.item.script !== req.current.segment.text ? `剛剛唸的解說：${req.current.item.script}` : '',
    req.current.item.extra ? `補充：${req.current.item.extra}` : '',
    req.after.length ? `後文：\n${req.after.map(plain).join('\n\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
  const text = (t: string) => [{ type: 'text' as const, text: t }]
  const messages = [
    { role: 'user' as const, parts: text(`目前聽到的內容：\n\n${ctx}`) },
    { role: 'assistant' as const, parts: text('好，我知道目前在哪裡了。') },
    ...req.history.slice(-4).flatMap((h) => [
      { role: 'user' as const, parts: text(h.question) },
      { role: 'assistant' as const, parts: text(h.answer) }
    ]),
    { role: 'user' as const, parts: text(req.question) }
  ]
  const answer = await runText(llm, { system: `${ASK_SYSTEM}\n${stylePrompt(req)}`, messages, maxTokens: 2000, effort: 'low' })
  return fixCjkChars(answer) || '這個問題一時答不上來。'
}

/** 測試模式（開發用）的假解說：每段唸第一個分句，refs 指向它 */
async function fakeParagraphs(chunk: Segment[]): Promise<LectureItem[]> {
  await new Promise((r) => setTimeout(r, 400))
  return chunk
    .filter((s) => !s.figure)
    .map((s) => {
      const c = s.clauses[0]
      const body = s.kind === 'code' ? '（測試模式）這裡有一段程式碼。' : c ? s.text.slice(c.start, c.end).trim() : s.text.slice(0, 40)
      return { sourceId: s.id, script: body, extra: '', sentences: [{ start: 0, end: body.length, refs: c ? [c.id] : [] }] }
    })
}
