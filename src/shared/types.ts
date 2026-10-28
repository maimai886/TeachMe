// 主程序、preload、畫面共用的型別。

/** 圖在頁面上的位置（比例 0–1，左上角為原點） */
export interface FigureBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 圖片或圖表：送給 AI 看圖講解 */
export interface SegmentFigure {
  /** PDF：整頁的畫面（GenerateRequest.images 裡的 key），同一頁的圖共用 */
  imageKey?: string
  /** 網頁：圖片網址，主程序用網頁的 cookie 下載 */
  src?: string
  /** 圖在那張畫面上的位置（PDF 用來告訴 AI 是哪一張、也用來高亮） */
  box?: FigureBox
  alt?: string
}

/** 原文的一個段落（或一張圖）。來源（PDF、網頁）負責切段，講課引擎只看這個。 */
export interface Segment {
  /** 在同一份文件裡唯一，例如 PDF 的 `p3-2`（第 3 頁第 2 段）、`p3-fig1`（第 3 頁第 1 張圖） */
  id: string
  text: string
  /** 給人和 AI 看的位置說明，例如「第 3 頁」 */
  location?: string
  figure?: SegmentFigure
}

/** 講課語氣（換了就重新產生講稿） */
export type LectureStyle = 'casual' | 'standard' | 'concise' | 'deep'
export const LECTURE_STYLES: { id: LectureStyle; label: string; hint: string }[] = [
  { id: 'casual', label: '輕鬆聊天', hint: '像朋友聊天，口氣輕鬆，多用生活例子' },
  { id: 'standard', label: '標準老師', hint: '清楚有條理的課堂講解' },
  { id: 'concise', label: '精簡重點', hint: '只講重點，每段一兩句' },
  { id: 'deep', label: '深入詳解', hint: '講得更細，補充背景和延伸' }
]

/** 講稿的一段，對應原文一個段落 */
export interface LectureItem {
  sourceId: string
  script: string
  /** 補充知識，可以是空字串 */
  extra: string
}

export interface Lecture {
  docKey: string
  title: string
  items: LectureItem[]
  /** 已經送去產生過講稿的段落 id（沒出現在 items 的代表 AI 判斷是雜訊而略過） */
  coveredIds: string[]
  complete: boolean
  model: string
  updatedAt: string
  /** 原文段落的指紋：網頁內容改過、段落對不上時作廢快取（PDF 用檔案雜湊當 key，不需要） */
  fingerprint?: string
  style: LectureStyle
  /** 快取的變體：語氣（之後加上 AI 來源和模型）；同一份文件不同變體各存一份 */
  variant: string
}

export interface GenerateRequest {
  docKey: string
  title: string
  segments: Segment[]
  fingerprint?: string
  style: LectureStyle
  /** PDF 有圖的頁面畫成的 JPEG（base64，不含 data: 前綴），key 對應 SegmentFigure.imageKey */
  images?: Record<string, string>
}

export interface LectureProgress {
  docKey: string
  style: LectureStyle
  lecture: Lecture
  /** 0–1 */
  progress: number
  error?: string
  /** 不是錯誤、但要讓使用者知道的事，例如「這個模型不能看圖，圖片先略過」 */
  notice?: string
}

export interface AskRequest {
  title: string
  question: string
  current: { segment: Segment; item: LectureItem }
  before: Segment[]
  after: Segment[]
  history: { question: string; answer: string }[]
}

export interface KeyStatus {
  /** 講稿用的 AI 能不能用（有金鑰，或是不需要金鑰的本機服務） */
  hasKey: boolean
  /** fake：測試模式 TEACHME_FAKE_LLM=1，不呼叫 API */
  source: 'settings' | 'env' | 'fake' | 'none'
}

/** AI 來源 */
export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'compat'
export const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: 'anthropic', label: 'Claude（Anthropic）' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'compat', label: 'OpenAI 相容（Ollama、LM Studio、OpenRouter…）' }
]

/** 某個用途（講稿／提問）用哪個來源的哪個模型 */
export interface LlmTask {
  provider: ProviderId
  model: string
}

export interface LlmSettingsView {
  script: LlmTask
  ask: LlmTask
  /** OpenAI 相容服務的網址，例如 http://localhost:11434/v1 */
  compatBaseUrl: string
  /** 每家的金鑰從哪來（金鑰本身不會傳到畫面） */
  keys: Record<ProviderId, 'settings' | 'env' | 'none'>
  fake: boolean
}

export interface LlmSettingsPatch {
  script?: LlmTask
  ask?: LlmTask
  compatBaseUrl?: string
}

export interface LlmTestResult {
  ok: boolean
  message: string
}

export interface ModelList {
  models: string[]
  /** true：從服務抓到的清單；false：內建的常用預設（可能過時） */
  live: boolean
  error?: string
}

export interface OpenedFile {
  name: string
  data: Uint8Array
}

/** 網頁來源的狀態（主程序 → 畫面） */
export interface WebState {
  /** 每次換頁加一；畫面用來丟掉舊頁的結果 */
  nav: number
  url: string
  title: string
  phase: 'loading' | 'extracting' | 'ready' | 'error'
  error?: string
  /** true：網頁本身沒東西可看（網址錯、載入失敗），畫面改顯示錯誤訊息 */
  blocking?: boolean
  segments?: Segment[]
}

/** 網頁 preload 抽出來的結果 */
export interface WebExtract {
  title: string
  segments: Segment[]
  /** true：Readability 找不到正文，改用整頁的段落 */
  fallback: boolean
}

export interface ViewBounds {
  x: number
  y: number
  width: number
  height: number
}

/** preload 暴露給畫面的 API（window.teachme） */
export interface TeachMeApi {
  openFile(): Promise<OpenedFile | null>
  /** 有給 fingerprint 時，指紋不同的快取當作沒有 */
  loadLecture(docKey: string, style: LectureStyle, fingerprint?: string): Promise<Lecture | null>
  generateLecture(req: GenerateRequest): Promise<void>
  cancelGenerate(docKey: string): Promise<void>
  onLectureProgress(cb: (p: LectureProgress) => void): () => void
  ask(req: AskRequest): Promise<string>
  getKeyStatus(): Promise<KeyStatus>
  llm: {
    get(): Promise<LlmSettingsView>
    set(patch: LlmSettingsPatch): Promise<LlmSettingsView>
    setKey(provider: ProviderId, key: string): Promise<LlmSettingsView>
    test(task: 'script' | 'ask'): Promise<LlmTestResult>
    models(provider: ProviderId): Promise<ModelList>
  }
  web: {
    open(url: string): Promise<void>
    close(): Promise<void>
    reextract(): Promise<void>
    highlight(sourceId: string | null): Promise<void>
    setBounds(b: ViewBounds): void
    setVisible(visible: boolean): void
    onState(cb: (s: WebState) => void): () => void
  }
}
