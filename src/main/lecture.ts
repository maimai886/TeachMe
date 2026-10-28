// 講稿的提示詞和流程：產生講稿（分批、結構化 JSON、可以附圖）、原文朗讀時的難懂處補充、回答插話提問。
// 共同規則不帶任何人設；口吻只從選到的風格（shared/styles.ts）加進來。實際呼叫哪一家 AI 由 llm/ 決定。
import type { AskRequest, LectureItem, Segment } from '@shared/types'
import { DETAILS, stylePrompt, type LessonOptions } from '@shared/styles'
import { fixCjkChars } from '@shared/text'
import { FAKE_LLM } from './store'
import type { PreparedImage } from './images'
import { runJson, runText, type Part, type ResolvedTask } from './llm'

/** 每批送出的原文字數上限：太大輸出會很久才回來，太小前後文會斷 */
const CHUNK_CHARS = 6000

const SCRIPT_SYSTEM = `你的工作是把一份文件轉成要唸出來的解說稿。聽的人會一邊聽、一邊看原文，唸到哪一筆，原文對應的地方就會亮起來。

共同規則：
- 用繁體中文（台灣用語）、口語、好聽懂。不要逐字唸原文，用自己的話把意思講清楚；口吻和詳細程度照使用者訊息裡的說明。
- 依原文順序，每個值得講的段落產生一筆，sourceId 必須是輸入裡的段落 id，不可以自己編。
- 頁碼、頁首頁尾、字數統計、閱讀時間、作者和日期、分享按鈕、重複的標題、目錄、參考文獻清單這類雜訊直接略過，不產生講稿。很短的標題可以和下一段一起講（用下一段的 id）。
- script 是要唸出來的話：不要 Markdown、條列符號、表情符號、網址；數字、符號、公式寫成唸得出來的樣子；英文術語可以保留，必要時順便說中文意思。
- 標成 [程式碼] 的項目不要唸程式碼本身，用一兩句說明它在做什麼；不重要的就略過。標成 [表格] 的項目講它要表達的重點，不要逐格唸。
- extra 是補充：原文沒寫、但真的有助理解的背景或例子，1 到 2 句。沒有真的需要就給空字串，大部分段落應該是空的。
- 每一筆要自然接上前一筆，聽起來是連續的解說，不是一段一段的摘要。不要每批重新開場或總結，不打招呼、不寒暄、不說客套的結語。
- 不要用固定句型開頭，例如「這一段」「這段在講」「本段」「接下來我們看」「接下來」「首先」「文章提到」「作者說」；相鄰幾筆的第一句不要用同樣的字或句型開始。不要提到「段落」「第幾段」這種結構字眼，直接講內容。
- 標成 [圖] 的項目是圖片或圖表，訊息裡附了它的畫面（PDF 是整頁畫面，會告訴你圖在頁面上的位置）。看圖說明它在表達什麼：主角、重要的數字或趨勢、想說明的觀念，以及和前後文的關係。sourceId 用那個圖的 id。只是裝飾的圖（logo、背景照片、分隔圖案）、看不清楚的、或沒有附畫面的就略過。`

const EXTRAS_SYSTEM = `使用者會逐字聽原文。你的工作是挑出原文裡真的難懂的地方（專有名詞、背景知識、隱含的前提、容易誤解的說法），為那些段落寫簡短的補充，幫助聽懂。

規則：
- 用繁體中文（台灣用語）、口語、好唸，不要 Markdown、條列符號、網址。
- 只為真的需要的段落產生一筆 {sourceId, extra}，大部分段落不需要，就不要列出。sourceId 必須是輸入裡的段落 id。
- extra 1 到 2 句，補原文沒講的東西，不要重複或改寫原文，不打招呼、不寒暄。口吻照使用者訊息裡的說明。`

const ITEMS_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { sourceId: { type: 'string' }, script: { type: 'string' }, extra: { type: 'string' } },
        required: ['sourceId', 'script', 'extra'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
}

const EXTRAS_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { sourceId: { type: 'string' }, extra: { type: 'string' } },
        required: ['sourceId', 'extra'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
}

/** 一張圖大約佔多少「字」的份量（Claude 看一張 1568 px 的圖約 1,500 token） */
const FIGURE_WEIGHT = 1500
const MAX_FIGURES_PER_CHUNK = 6

export function chunkSegments(segments: Segment[]): Segment[][] {
  const chunks: Segment[][] = []
  let cur: Segment[] = []
  let size = 0
  let figs = 0
  for (const s of segments) {
    const w = s.figure ? FIGURE_WEIGHT : s.text.length
    if (cur.length && (size + w > CHUNK_CHARS || (s.figure && figs >= MAX_FIGURES_PER_CHUNK))) {
      chunks.push(cur)
      cur = []
      size = 0
      figs = 0
    }
    cur.push(s)
    size += w
    if (s.figure) figs++
  }
  if (cur.length) chunks.push(cur)
  return chunks
}

const pct = (n: number) => `${Math.round(n * 100)}%`
const KIND_TAG = { code: ' [程式碼]', table: ' [表格]' } as const

function formatSegment(s: Segment): string {
  const head = `[${s.id}]${s.location ? `（${s.location}）` : ''}`
  if (!s.figure) return `${head}${s.kind && s.kind !== 'text' ? KIND_TAG[s.kind] : ''}\n${s.text}`
  const where = s.figure.box
    ? `位置：頁面由上往下 ${pct(s.figure.box.y0)}–${pct(s.figure.box.y1)}、由左往右 ${pct(s.figure.box.x0)}–${pct(s.figure.box.x1)}`
    : ''
  return `${head} [圖] ${s.figure.alt ? `${s.figure.alt}　` : ''}${where}`.trim()
}

const formatSegments = (segs: Segment[]) => segs.map(formatSegment).join('\n\n')

const imageKeyOf = (s: Segment) => s.figure?.imageKey ?? s.figure?.src

/** 把這批的圖排在文字前面（每張圖前面一行說明它是哪個 [圖]） */
function imageParts(chunk: Segment[], images: Map<string, PreparedImage>): Part[] {
  const blocks: Part[] = []
  const seen = new Set<string>()
  for (const s of chunk) {
    const key = imageKeyOf(s)
    if (!key || seen.has(key) || !images.has(key)) continue
    seen.add(key)
    const ids = chunk.filter((o) => imageKeyOf(o) === key).map((o) => o.id)
    const label = s.figure?.imageKey ? `${s.location ?? ''}的整頁畫面，含圖 ${ids.join('、')}：` : `圖 ${ids.join('、')}：`
    blocks.push({ type: 'text', text: label })
    const img = images.get(key)!
    blocks.push({ type: 'image', mediaType: img.mediaType, data: img.data })
  }
  return blocks
}

/** 口吻和詳細程度放在使用者訊息裡（系統提示保持不變，才吃得到快取） */
const guideText = (o: LessonOptions) => [stylePrompt(o), DETAILS.find((d) => d.id === o.detail)?.prompt ?? ''].join('\n')

export async function generateChunk(opts: {
  llm: ResolvedTask | null
  title: string
  chunk: Segment[]
  isFirst: boolean
  /** 上一批的最後幾段原文，只當前文參考，不要講 */
  previous: Segment[]
  options: LessonOptions
  /** 這批用得到的圖（key 是 imageKey 或 src）；沒拿到圖的 [圖] 不送 */
  images: Map<string, PreparedImage>
  signal: AbortSignal
}): Promise<{ items: LectureItem[]; imagesDropped: boolean }> {
  let chunk = opts.chunk.filter((s) => !s.figure || opts.images.has(imageKeyOf(s) ?? ''))
  if (!chunk.length) return { items: [], imagesDropped: false }
  if (FAKE_LLM) return { items: await fakeChunk(chunk, opts.options, opts.images), imagesDropped: false }
  if (!opts.llm) throw new Error('還沒設定 AI 來源')
  const parts = [`文件標題：${opts.title}`, guideText(opts.options)]
  if (opts.previous.length) parts.push(`前文（已經講過，只供參考，不要產生講稿）：\n${formatSegments(opts.previous)}`)
  parts.push(`${opts.isFirst ? '這是文件的開頭。' : '這是文件中間的一部分，直接接著前文講。'}請為以下段落產生解說稿：\n\n${formatSegments(chunk)}`)

  const { data, imagesDropped } = await runJson<{ items: LectureItem[] }>(opts.llm, {
    system: SCRIPT_SYSTEM,
    messages: [{ role: 'user', parts: [...imageParts(chunk, opts.images), { type: 'text', text: parts.join('\n\n') }] }],
    schema: ITEMS_SCHEMA,
    maxTokens: 32000,
    effort: 'medium',
    signal: opts.signal
  })
  // 模型不能看圖：圖都略過了，[圖] 的講稿不收
  if (imagesDropped) chunk = chunk.filter((s) => !s.figure)
  const valid = new Set(chunk.map((s) => s.id))
  const items = (Array.isArray(data?.items) ? data.items : [])
    .filter((it) => it && valid.has(it.sourceId) && typeof it.script === 'string' && it.script.trim())
    .map((it) => ({ sourceId: it.sourceId, script: fixCjkChars(it.script), extra: fixCjkChars(it.extra ?? '') }))
  return { items, imagesDropped }
}

/** 原文朗讀＋難懂處補充：只請 AI 寫 extra（不看圖、不改寫原文），回傳 sourceId → extra */
export async function generateExtras(opts: {
  llm: ResolvedTask | null
  title: string
  chunk: Segment[]
  options: LessonOptions
  signal: AbortSignal
}): Promise<Map<string, string>> {
  const chunk = opts.chunk.filter((s) => !s.figure)
  const out = new Map<string, string>()
  if (!chunk.length) return out
  if (FAKE_LLM) {
    await new Promise((r) => setTimeout(r, 300))
    chunk.forEach((s, i) => i % 4 === 1 && out.set(s.id, '（測試模式）難懂處的補充會出現在這裡。'))
    return out
  }
  if (!opts.llm) throw new Error('還沒設定 AI 來源')
  const { data } = await runJson<{ items: { sourceId: string; extra: string }[] }>(opts.llm, {
    system: EXTRAS_SYSTEM,
    messages: [
      {
        role: 'user',
        parts: [{ type: 'text', text: `文件標題：${opts.title}\n${stylePrompt(opts.options)}\n\n原文：\n\n${formatSegments(chunk)}` }]
      }
    ],
    schema: EXTRAS_SCHEMA,
    maxTokens: 8000,
    effort: 'low',
    signal: opts.signal
  })
  const valid = new Set(chunk.map((s) => s.id))
  for (const it of Array.isArray(data?.items) ? data.items : []) {
    if (it && valid.has(it.sourceId) && typeof it.extra === 'string' && it.extra.trim()) out.set(it.sourceId, fixCjkChars(it.extra))
  }
  return out
}

const ASK_SYSTEM = `使用者正在聽一份文件的解說，按了暫停問一個問題。根據目前的段落和前後文回答。
- 用繁體中文（台灣用語）、口語；答案會被唸出來，所以不要 Markdown、條列符號、表情符號、網址。
- 簡短：通常 2 到 5 句，最多 200 字。直接回答，不寒暄。
- 原文沒提到的可以用一般知識回答，但要說清楚那是補充；不知道就說不確定。
- 口吻照下面的說明。`

export async function answerQuestion(llm: ResolvedTask | null, req: AskRequest): Promise<string> {
  if (FAKE_LLM) return `（測試模式）這裡會是 AI 對「${req.question}」的回答。`
  if (!llm) throw new Error('還沒設定 AI 來源')
  const ctx = [
    `文件標題：${req.title}`,
    req.before.length ? `前文：\n${formatSegments(req.before)}` : '',
    `目前段落：\n${formatSegments([req.current.segment])}`,
    req.current.item.script !== req.current.segment.text ? `剛剛唸的解說：${req.current.item.script}` : '',
    req.current.item.extra ? `補充：${req.current.item.extra}` : '',
    req.after.length ? `後文：\n${formatSegments(req.after)}` : ''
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

/**
 * 測試模式（TEACHME_FAKE_LLM=1）的假講稿：唸段落的前一兩句完整的句子。
 * 只在測試模式出現；畫面上會標示「測試模式」。
 */
async function fakeChunk(chunk: Segment[], o: LessonOptions, images: Map<string, PreparedImage>): Promise<LectureItem[]> {
  await new Promise((r) => setTimeout(r, 400))
  const len = { short: 40, standard: 80, detailed: 160 }[o.detail]
  return chunk.map((s, i) => {
    if (s.figure) {
      // 測試模式看不到圖，但把真的會送出去的圖片尺寸說出來，用來確認圖片有準備好
      const img = images.get(imageKeyOf(s) ?? '')!
      const kb = Math.round((img.data.length * 3) / 4 / 1024)
      const size = img.width ? `${img.width} 乘 ${img.height}` : img.mediaType.slice(6)
      return { sourceId: s.id, script: `（測試模式）這張圖 ${size}，大約 ${kb} KB，正式使用時由 AI 說明。`, extra: '' }
    }
    if (s.kind === 'code') return { sourceId: s.id, script: '（測試模式）這裡有一段程式碼，正式使用時由 AI 說明它在做什麼。', extra: '' }
    return {
      sourceId: s.id,
      script: firstSentences(s.text, len),
      extra: o.detail === 'detailed' && i % 3 === 2 ? '（測試模式）補充說明會出現在這裡。' : ''
    }
  })
}

/** 取開頭幾個完整的句子，總長盡量不超過 max（第一句太長就整句保留） */
function firstSentences(text: string, max: number): string {
  const parts = text.match(/[^。！？!?；;]+[。！？!?；;]*/g) ?? [text]
  let out = ''
  for (const p of parts) {
    if (out && out.length + p.length > max) break
    out += p
  }
  return out.trim()
}
