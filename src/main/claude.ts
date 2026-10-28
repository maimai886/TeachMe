// 呼叫 Claude：產生講稿（Sonnet 5.5，分批、結構化輸出）和回答插話提問（Haiku 5.5）。
import Anthropic from '@anthropic-ai/sdk'
import type { AskRequest, LectureItem, LectureStyle, Segment } from '@shared/types'
import { fixCjkChars } from '@shared/text'
import { FAKE_LLM } from './store'
import type { PreparedImage } from './images'

export const SCRIPT_MODEL = 'claude-sonnet-5-5'
export const ASK_MODEL = 'claude-haiku-5-5'

/** 每批送出的原文字數上限：太大輸出會很久才回來，太小前後文會斷 */
const CHUNK_CHARS = 6000

const SCRIPT_SYSTEM = `你是一位很會上課的老師，要把一份文件「講」給學生聽。學生會一邊聽你講，一邊看原文，你講到哪一段，原文那一段就會亮起來。

規則：
- 用繁體中文（台灣用語）、口語、像在教室裡講課。不要逐字唸原文，而是用自己的話解釋重點，必要時舉例或打比方。
- 依原文順序，每個值得講的段落產生一筆講稿，sourceId 必須是輸入裡的段落 id，不可以自己編。
- 頁碼、頁首頁尾、重複的標題、目錄、參考文獻清單這類雜訊直接略過，不要產生講稿。很短的標題可以和下一段一起講（用下一段的 id）。
- script 是要唸出來的話：不要 Markdown、不要條列符號、不要表情符號、不要網址；數字和符號寫成好唸的樣子。一般段落 2 到 5 句，重要或難的段落可以多講。
- extra 是補充知識：原文沒寫、但有助理解的背景、延伸、常見誤解或實際例子，1 到 3 句；沒有值得補充的就給空字串，不要硬湊。
- 這是一整堂課中間的一部分時，不要每批都重新打招呼或總結，直接接著講。只有第一批可以用一兩句開場。
- 像一堂連續的課，不是一段一段的摘要：每一筆的開頭要自然地接上一筆（承接上一個概念、提出問題、對比、舉例、轉折都可以），讓學生聽起來是一直講下去的。
- 不要用固定句型開頭，尤其是「這一段」「這段在講」「這段說」「本段」「接下來我們看」「接下來」「首先」「文章提到」「作者說」。相鄰幾筆的第一句不要用同樣的字或句型開始。
- 不要提到「段落」「這一段」「原文第幾段」這種結構字眼，直接講內容本身。
- 標成 [圖] 的項目是圖片或圖表，訊息裡附了它的畫面（PDF 是整頁畫面，會告訴你圖在頁面上的位置）。請看圖，用口語解釋它在表達什麼：主角是什麼、重要的數字或趨勢、想說明的觀念，以及和前後文的關係。sourceId 用那個圖的 id。只是裝飾的圖（logo、背景照片、分隔圖案）或看不清楚的就略過。沒有附畫面的 [圖] 也略過。`

/** 語氣說明放在使用者訊息裡（系統提示保持不變，才吃得到快取） */
const STYLE_GUIDE: Record<LectureStyle, string> = {
  casual: '語氣：輕鬆聊天。像學長姐跟學弟妹聊天，口氣輕鬆、可以開點小玩笑，多用生活中的例子和比喻；script 2 到 4 句。',
  standard: '語氣：標準老師。清楚、有條理、親切的課堂講解；script 2 到 5 句。',
  concise: '語氣：精簡重點。只講最重要的觀念，script 1 到 2 句；extra 只在真的很重要時才給，否則空字串。',
  deep: '語氣：深入詳解。講得更仔細，解釋原因和背後的機制，必要時舉兩個例子；script 4 到 8 句，extra 盡量提供背景或延伸。'
}

const LECTURE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sourceId: { type: 'string' },
          script: { type: 'string' },
          extra: { type: 'string' }
        },
        required: ['sourceId', 'script', 'extra'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
} as const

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

function formatSegment(s: Segment): string {
  const head = `[${s.id}]${s.location ? `（${s.location}）` : ''}`
  if (!s.figure) return `${head}\n${s.text}`
  const where = s.figure.box
    ? `位置：頁面由上往下 ${pct(s.figure.box.y0)}–${pct(s.figure.box.y1)}、由左往右 ${pct(s.figure.box.x0)}–${pct(s.figure.box.x1)}`
    : ''
  return `${head} [圖] ${s.figure.alt ? `${s.figure.alt}　` : ''}${where}`.trim()
}

const formatSegments = (segs: Segment[]) => segs.map(formatSegment).join('\n\n')

const imageKeyOf = (s: Segment) => s.figure?.imageKey ?? s.figure?.src

/** 把這批的圖排在文字前面（每張圖前面一行說明它是哪個 [圖]） */
function imageBlocks(chunk: Segment[], images: Map<string, PreparedImage>): Anthropic.ContentBlockParam[] {
  const blocks: Anthropic.ContentBlockParam[] = []
  const seen = new Set<string>()
  for (const s of chunk) {
    const key = imageKeyOf(s)
    if (!key || seen.has(key) || !images.has(key)) continue
    seen.add(key)
    const ids = chunk.filter((o) => imageKeyOf(o) === key).map((o) => o.id)
    const label = s.figure?.imageKey ? `${s.location ?? ''}的整頁畫面，含圖 ${ids.join('、')}：` : `圖 ${ids.join('、')}：`
    blocks.push({ type: 'text', text: label })
    const img = images.get(key)!
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })
  }
  return blocks
}

export async function generateChunk(opts: {
  apiKey: string
  title: string
  chunk: Segment[]
  isFirst: boolean
  /** 上一批的最後幾段原文，只當前文參考，不要講 */
  previous: Segment[]
  style: LectureStyle
  /** 這批用得到的圖（key 是 imageKey 或 src）；沒拿到圖的 [圖] 不送 */
  images: Map<string, PreparedImage>
  signal: AbortSignal
}): Promise<LectureItem[]> {
  const chunk = opts.chunk.filter((s) => !s.figure || opts.images.has(imageKeyOf(s) ?? ''))
  if (!chunk.length) return []
  if (FAKE_LLM) return fakeChunk(chunk, opts.style, opts.images)
  const client = new Anthropic({ apiKey: opts.apiKey })
  const parts = [`文件標題：${opts.title}`, STYLE_GUIDE[opts.style]]
  if (opts.previous.length) {
    parts.push(`前文（已經講過，只供參考，不要產生講稿）：\n${formatSegments(opts.previous)}`)
  }
  parts.push(
    `${opts.isFirst ? '這是這堂課的第一部分。' : '這是這堂課中間的一部分，直接接著講。'}請為以下段落產生講稿：\n\n${formatSegments(chunk)}`
  )

  const stream = client.beta.messages.stream(
    {
      model: SCRIPT_MODEL,
      max_tokens: 32000,
      system: [{ type: 'text', text: SCRIPT_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [...imageBlocks(chunk, opts.images), { type: 'text', text: parts.join('\n\n') }] }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: LECTURE_SCHEMA } },
      // 被安全分類器誤擋時，由伺服器自動改用合適的模型重跑
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    },
    { signal: opts.signal }
  )
  const msg = await stream.finalMessage()
  if (msg.stop_reason === 'refusal') throw new Error('Claude 拒絕產生這一段的講稿')
  if (msg.stop_reason === 'max_tokens') throw new Error('講稿太長被截斷（max_tokens）')
  const text = msg.content
    .filter((b) => b.type === 'text')
    .map((b) => (b as { text: string }).text)
    .join('')
  const parsed = JSON.parse(text) as { items: LectureItem[] }
  const valid = new Set(chunk.map((s) => s.id))
  return parsed.items
    .filter((it) => valid.has(it.sourceId) && it.script.trim())
    .map((it) => ({ ...it, script: fixCjkChars(it.script), extra: fixCjkChars(it.extra) }))
}

/** 把 SDK 的錯誤轉成給人看的中文 */
export function friendlyError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return '金鑰無效，請到「設定」重新輸入'
  if (e instanceof Anthropic.PermissionDeniedError) return '這把金鑰沒有權限使用這個模型'
  if (e instanceof Anthropic.RateLimitError) return '呼叫太頻繁或額度用完，稍後再試'
  if (e instanceof Anthropic.APIConnectionError) return '連不到 Claude，請檢查網路'
  if (e instanceof Anthropic.APIError) return `Claude 回傳錯誤（${e.status ?? '?'}）：${e.message}`
  return e instanceof Error ? e.message : String(e)
}

const ASK_SYSTEM = `你是正在上課的老師，學生剛剛按暫停問了一個問題。根據目前講到的段落和前後文回答。
- 用繁體中文（台灣用語）、口語，像當面回答學生；答案會被唸出來，所以不要 Markdown、條列符號、表情符號、網址。
- 簡短：通常 2 到 5 句，最多 200 字。先直接回答，再補一句連回課文。
- 原文沒提到的可以用一般知識回答，但要說清楚那是補充；不知道就說不確定。`

export async function answerQuestion(apiKey: string, req: AskRequest): Promise<string> {
  if (FAKE_LLM) return `這是測試模式的回答。你問的是：${req.question}。我們回到課文繼續。`
  const client = new Anthropic({ apiKey })
  const ctx = [
    `文件標題：${req.title}`,
    req.before.length ? `前文：\n${formatSegments(req.before)}` : '',
    `目前段落：\n${formatSegments([req.current.segment])}`,
    `老師剛剛對這段的講解：${req.current.item.script}${req.current.item.extra ? `\n補充：${req.current.item.extra}` : ''}`,
    req.after.length ? `後文：\n${formatSegments(req.after)}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `上課內容：\n\n${ctx}` }]
  messages.push({ role: 'assistant', content: '好，我知道現在講到哪裡了。' })
  for (const h of req.history.slice(-4)) {
    messages.push({ role: 'user', content: h.question }, { role: 'assistant', content: h.answer })
  }
  messages.push({ role: 'user', content: req.question })

  const msg = await client.messages.create({
    model: ASK_MODEL,
    max_tokens: 2000,
    system: ASK_SYSTEM,
    messages,
    output_config: { effort: 'low' }
  })
  if (msg.stop_reason === 'refusal') return '這個問題我沒辦法回答，我們繼續上課吧。'
  return msg.content
    .filter((b) => b.type === 'text')
    .map((b) => (b as { text: string }).text)
    .join('')
    .trim()
}

/**
 * 測試模式的假講稿：唸段落的前一兩句（完整的句子），開頭換著用不同的接話，聽起來像一堂連續的課。
 * 畫面上會標示「測試模式」，不會被誤以為是 AI 講的。
 */
const FAKE_OPENERS = ['', '你看，', '重點在這裡：', '再往下，', '', '有意思的是，', '講白一點，', '順著這個想法，', '', '換個角度，']
let fakeCount = 0
async function fakeChunk(
  chunk: Segment[],
  style: LectureStyle,
  images: Map<string, PreparedImage>
): Promise<LectureItem[]> {
  await new Promise((r) => setTimeout(r, 400))
  const len = { casual: 60, standard: 80, concise: 30, deep: 160 }[style]
  return chunk.map((s, i) => {
    const n = fakeCount++
    if (s.figure) {
      // 測試模式看不到圖，但把真的會送出去的圖片尺寸說出來，用來確認圖片有準備好
      const img = images.get(imageKeyOf(s) ?? '')!
      const kb = Math.round((img.data.length * 3) / 4 / 1024)
      return {
        sourceId: s.id,
        script: `這裡有一張圖，正式上課時老師會看著它講解。測試模式收到的圖片${
          img.width ? `是 ${img.width} 乘 ${img.height}` : `格式是 ${img.mediaType.slice(6)}`
        }，大約 ${kb} KB。`,
        extra: ''
      }
    }
    const body = firstSentences(s.text, len)
    const opener = style === 'casual' ? ['嘿，', '你想想，', '說真的，', ''][n % 4] : FAKE_OPENERS[n % FAKE_OPENERS.length]
    return {
      sourceId: s.id,
      script: n === 0 ? `好，我們開始。${body}` : opener + body,
      extra:
        style === 'deep' || (style !== 'concise' && i % 3 === 2) ? '（測試模式）這裡會放 AI 補充的背景知識。' : ''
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
