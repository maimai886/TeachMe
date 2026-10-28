// AI 來源的共同介面。講稿和提問都只透過這層呼叫，換來源不用改上層。
import type { ProviderId } from '../shared/types'

export type Part = { type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string }

export interface ChatMessage {
  role: 'user' | 'assistant'
  parts: Part[]
}

export interface ChatRequest {
  model: string
  system: string
  messages: ChatMessage[]
  maxTokens: number
  /** 要結構化 JSON 輸出時給 JSON Schema；不支援的模型由上層退回「要求 JSON＋解析」 */
  schema?: Record<string, unknown>
  /** 思考深度：low 適合短回答，medium 適合寫講稿（只有支援的來源會用） */
  effort?: 'low' | 'medium'
  signal?: AbortSignal
}

export interface Provider {
  id: ProviderId
  /** 回傳模型的文字輸出（要 JSON 時是 JSON 字串，可能被包在 ``` 裡） */
  chat(req: ChatRequest): Promise<string>
  /** 這個來源目前能用的模型 */
  listModels(): Promise<string[]>
}

/** 模型不能看圖：上層會拿掉圖片重試，並提示使用者 */
export class ImageUnsupportedError extends Error {}

/** 回應不是合法 JSON（上層會重試一次） */
export class BadJsonError extends Error {}

export const hasImages = (req: ChatRequest) => req.messages.some((m) => m.parts.some((p) => p.type === 'image'))

/** 錯誤訊息看起來是「不支援圖片」 */
export const looksLikeNoVision = (msg: string) =>
  /image|vision|multimodal|multi-modal|圖片/i.test(msg) && /not support|unsupported|does not|cannot|invalid|不支援/i.test(msg)
