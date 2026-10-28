// 講解風格和詳細程度：都是資料，新增風格只要在 STYLES 加一筆，不用改程式。
// prompt 片段會接在共同規則後面（講稿和插話提問都用同一個風格）。

export interface StyleDef {
  id: string
  label: string
  /** 選單上的一句說明 */
  hint: string
  /** 加進 AI 提示的口吻描述 */
  prompt: string
}

export const STYLES: StyleDef[] = [
  {
    id: 'plain',
    label: '白話解說',
    hint: '用自己的話把原文意思講清楚，不扮角色，必要時才補充',
    prompt:
      '口吻：中性、直接、白話。用自己的話把原文的意思講清楚，像一個懂這個主題的人在旁邊說明。不扮演任何角色，不打招呼、不寒暄、不總結客套。內容以原文為主，原文沒講的只在真的需要時才補。'
  },
  {
    id: 'teacher',
    label: '老師',
    hint: '課堂講解的口吻，有條理、會舉例',
    prompt: '口吻：老師在課堂上講解，親切、有條理，會用例子和比喻幫助理解，可以偶爾提問引導思考。'
  },
  {
    id: 'friend',
    label: '朋友聊天',
    hint: '輕鬆口語，像朋友跟你說重點',
    prompt: '口吻：像朋友聊天，輕鬆口語，直接講重點，可以用生活中的例子，但不要裝熟、不要過度開玩笑。'
  },
  {
    id: 'podcast',
    label: 'Podcast 主持',
    hint: '有節奏感，會帶出重點和轉折',
    prompt: '口吻：Podcast 主持人，有節奏感，會點出重點、轉折和「為什麼重要」，句子長短交錯，聽起來流暢。'
  },
  {
    id: 'concise',
    label: '精簡重點',
    hint: '只講結論和關鍵數字，越短越好',
    prompt: '口吻：極簡。只講結論和關鍵數字，能一句講完就不要兩句，不舉例、不鋪陳。'
  },
  {
    id: 'custom',
    label: '自訂',
    hint: '自己寫一段風格描述',
    prompt: '' // 由使用者在設定裡填寫
  }
]

export const DEFAULT_STYLE = 'plain'

export type Detail = 'short' | 'standard' | 'detailed'

export const DETAILS: { id: Detail; label: string; prompt: string }[] = [
  { id: 'short', label: '簡短', prompt: '詳細程度：簡短。每筆 script 1 到 2 句；extra 幾乎都留空。' },
  { id: 'standard', label: '標準', prompt: '詳細程度：標準。每筆 script 2 到 4 句，重要或難懂的地方可以多講一點。' },
  { id: 'detailed', label: '詳細', prompt: '詳細程度：詳細。每筆 script 4 到 8 句，解釋原因和背後的機制，必要時舉例；extra 可以補背景或延伸。' }
]

/** 白話解說：AI 用自己的話講；原文朗讀：逐字唸原文（不用 AI，除非打開「難懂處補充」） */
export type ReadMode = 'explain' | 'original'

export interface LessonOptions {
  mode: ReadMode
  style: string
  detail: Detail
  /** 選「自訂」時的風格描述 */
  customStyle: string
  /** 原文朗讀時，讓 AI 只為難懂的地方寫補充 */
  originalExtras: boolean
}

export const DEFAULT_OPTIONS: LessonOptions = {
  mode: 'explain',
  style: DEFAULT_STYLE,
  detail: 'standard',
  customStyle: '',
  originalExtras: false
}

/** 這個風格給 AI 的口吻描述 */
export function stylePrompt(o: Pick<LessonOptions, 'style' | 'customStyle'>): string {
  if (o.style === 'custom') return o.customStyle.trim() ? `口吻：${o.customStyle.trim()}` : STYLES[0].prompt
  return (STYLES.find((s) => s.id === o.style) ?? STYLES[0]).prompt
}

/** 會影響講稿內容的設定都進快取 key：換了就是另一份講稿 */
export function optionsVariant(o: LessonOptions): string {
  if (o.mode === 'original') return o.originalExtras ? 'original-extras' : 'original'
  const custom = o.style === 'custom' ? `-${hashText(o.customStyle.trim())}` : ''
  return `explain-${o.style}${custom}-${o.detail}`
}

/** 很短的文字雜湊（不用加密強度，只要不同描述得到不同 key） */
function hashText(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
