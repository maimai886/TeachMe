// 主程序、preload、畫面共用的型別。

/** 原文的一個段落。來源（PDF、之後的網頁）負責切段，講課引擎只看這個。 */
export interface Segment {
  /** 在同一份文件裡唯一，例如 PDF 的 `p3-2`（第 3 頁第 2 段） */
  id: string
  text: string
  /** 給人和 AI 看的位置說明，例如「第 3 頁」 */
  location?: string
}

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
}

export interface GenerateRequest {
  docKey: string
  title: string
  segments: Segment[]
}

export interface LectureProgress {
  docKey: string
  lecture: Lecture
  /** 0–1 */
  progress: number
  error?: string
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
  hasKey: boolean
  source: 'settings' | 'env' | 'none'
}

export interface OpenedFile {
  name: string
  data: Uint8Array
}

/** preload 暴露給畫面的 API（window.teachme） */
export interface TeachMeApi {
  openFile(): Promise<OpenedFile | null>
  loadLecture(docKey: string): Promise<Lecture | null>
  generateLecture(req: GenerateRequest): Promise<void>
  cancelGenerate(docKey: string): Promise<void>
  onLectureProgress(cb: (p: LectureProgress) => void): () => void
  ask(req: AskRequest): Promise<string>
  getKeyStatus(): Promise<KeyStatus>
  setApiKey(key: string): Promise<KeyStatus>
}
