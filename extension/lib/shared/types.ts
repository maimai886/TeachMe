// 擴充各部分（背景、側邊面板、網頁內容腳本、PDF 檢視頁）共用的型別。
import type { LessonOptions } from './styles'

/** 圖在頁面上的位置（比例 0–1，左上角為原點） */
export interface FigureBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 圖片或圖表：送給 AI 看圖講解 */
export interface SegmentFigure {
  /** PDF：整頁的畫面（images 裡的 key），同一頁的圖共用 */
  imageKey?: string
  /** 網頁：圖片網址，背景用擴充的權限下載 */
  src?: string
  box?: FigureBox
  alt?: string
}

/** 段落裡依標點切出的一小句（在段落文字裡的位置） */
export interface Clause {
  id: string
  start: number
  end: number
}

/** 原文的一個段落（或一張圖）。text 和原頁面上的字一個對一個，高亮靠這個位置對回去 */
export interface Segment {
  /** 在同一頁裡唯一，例如 `w-12`、PDF 的 `p3-2`、圖 `w-fig1` */
  id: string
  text: string
  location?: string
  figure?: SegmentFigure
  /** 程式碼、表格：解說時只講重點，原文朗讀時略過 */
  kind?: 'text' | 'code' | 'table'
  clauses: Clause[]
}

/** 講稿裡的一句，以及它在講的原文分句 */
export interface ScriptSentence {
  start: number
  end: number
  /** 原文分句 id；沒有就只亮段落 */
  refs: string[]
}

/** 播放單位：對應原文一個段落 */
export interface LectureItem {
  sourceId: string
  script: string
  extra: string
  /** 白話解說：每句講稿對應的原文分句 */
  sentences?: ScriptSentence[]
  /** true：script 就是原文（原文朗讀），字的位置可以直接對到原頁面 */
  verbatim?: boolean
  /** 開場、收尾、圖片解說：和逐段解說可能同一個 sourceId，用 key 區分（播放清單裡唯一） */
  key?: string
  /** 全頁講稿的開場或收尾：點原文跳過去時不會跳到這裡 */
  lead?: 'intro' | 'outro'
}

/** AI 回來的一句講稿和它在講的原文分句 id（開場、收尾可以引用整頁任何分句） */
export interface RawSentence {
  text: string
  refs: string[]
}

/** 解讀的內部單位（各自快取）。使用者選的是 Coverage，全頁解讀＝開場和重點＋逐段＋圖片 */
export type Scope = 'summary' | 'paragraphs' | 'images' | 'selection'

/** 使用者選的解讀範圍：全頁解讀（預設）、只解讀選取的部分、只解析圖片。每一種都產出可以從頭播的講稿 */
export type Coverage = 'page' | 'selection' | 'images'

export const COVERAGE_SCOPES: Record<Coverage, Scope[]> = {
  page: ['summary', 'paragraphs', 'images'],
  selection: ['selection'],
  images: ['images']
}

export interface PageSummary {
  /** 側邊欄的重點清單 */
  points: string[]
  conclusion: string
  /** 全頁講稿的開場（唸出來的版本：這頁在講什麼、重點是什麼） */
  intro?: RawSentence[]
  /** 收尾一兩句 */
  outro?: RawSentence[]
}

export interface ImageNote {
  sourceId: string
  title: string
  explanation: string
}

/** 一頁的解讀結果（各範圍分開存，加選範圍時只補做沒做的） */
export interface Interpretation {
  summary?: PageSummary
  items?: LectureItem[]
  images?: ImageNote[]
  /** 選取範圍的段落解說 */
  selection?: LectureItem[]
}

export interface PageContent {
  /** 快取用：網址（PDF 是檔案雜湊）加切段版本 */
  docKey: string
  url: string
  title: string
  segments: Segment[]
  /** 網頁上反白的段落 id（「只解讀選取的部分」用） */
  selectedIds?: string[]
}

export interface InterpretRequest {
  docKey: string
  title: string
  segments: Segment[]
  scopes: Scope[]
  options: LessonOptions
  selectedIds?: string[]
  /** PDF 有圖的頁面畫成的 JPEG（base64），key 對應 SegmentFigure.imageKey */
  images?: Record<string, string>
}

export interface InterpretProgress {
  docKey: string
  scope: Scope
  /** 0–1 */
  progress: number
  result: Interpretation
  done: boolean
  error?: string
  notice?: string
}

export interface CostEstimate {
  chars: number
  images: number
  /** 美元；null 表示不知道這個模型的價格；0 表示免費（本機） */
  usd: number | null
  model: string
  /** 已經有快取、不用再做的範圍 */
  cached: Scope[]
}

export interface AskRequest {
  title: string
  style: string
  customStyle: string
  question: string
  current: { segment: Segment; item: LectureItem }
  before: Segment[]
  after: Segment[]
  /** 剛剛唸過的講解（包含圖片解說：圖裡的字原文沒有，問圖的問題要靠這個） */
  recent?: string[]
  history: { question: string; answer: string }[]
}

export interface KeyStatus {
  hasKey: boolean
}

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'compat'
export const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: 'anthropic', label: 'Claude（Anthropic）' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'compat', label: 'OpenAI 相容（Ollama、LM Studio、OpenRouter…）' }
]

export interface LlmTask {
  provider: ProviderId
  model: string
}

export interface LlmSettingsView {
  script: LlmTask
  ask: LlmTask
  compatBaseUrl: string
  keys: Record<ProviderId, 'settings' | 'none'>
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
  live: boolean
  error?: string
}
