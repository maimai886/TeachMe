// AI 來源的入口：依設定挑來源、處理各家差異（JSON 輸出、不能看圖、錯誤訊息），上層只呼叫 runJson／runText。
import type { LlmTask, LlmTestResult, ModelList, ProviderId } from '../shared/types'
import { getLlmConfig, resolveKey } from '../store'
import { anthropicProvider } from './anthropic'
import { geminiProvider } from './gemini'
import { openaiProvider } from './openai'
import { BadJsonError, hasImages, ImageUnsupportedError, type ChatRequest, type Provider } from './types'

export type { ChatRequest, Part } from './types'

const LABEL: Record<ProviderId, string> = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', compat: 'AI 服務' }

/** 內建的常用模型（抓不到清單時用；可能過時，設定頁也能手打） */
export const MODEL_PRESETS: Record<ProviderId, string[]> = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-5', 'gpt-5-mini', 'gpt-4.1-mini'],
  gemini: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
  compat: ['qwen2.5:7b', 'qwen2.5vl:7b', 'gemma3:4b']
}

/** 測試時把 OpenAI、Gemini 指到假伺服器（存在 chrome.storage.local 的 devBaseUrls，正式使用不會設） */
let OPENAI_BASE: string | undefined
let GEMINI_BASE: string | undefined
export function setDevBaseUrls(v: { openai?: string; gemini?: string } | undefined): void {
  OPENAI_BASE = v?.openai || undefined
  GEMINI_BASE = v?.gemini || undefined
}

const isOllama = (url: string) => /:11434(\/|$)/.test(url)
const isLmStudio = (url: string) => /:1234(\/|$)/.test(url)

export interface ResolvedTask {
  provider: Provider
  task: LlmTask
  baseUrl?: string
}

export async function resolveTask(which: 'script' | 'ask'): Promise<ResolvedTask> {
  const cfg = await getLlmConfig()
  const task = cfg[which]
  return { provider: await makeProvider(task.provider, cfg.compatBaseUrl), task, baseUrl: task.provider === 'compat' ? cfg.compatBaseUrl : undefined }
}

async function makeProvider(id: ProviderId, compatBaseUrl: string): Promise<Provider> {
  const { key } = await resolveKey(id)
  if (id !== 'compat' && !key) throw new Error(`還沒設定 ${LABEL[id]} 的 API 金鑰（右上角「設定」）`)
  switch (id) {
    case 'anthropic':
      return anthropicProvider(key!)
    case 'openai':
      return openaiProvider({ id: 'openai', apiKey: key!, baseURL: OPENAI_BASE })
    case 'gemini':
      return geminiProvider(key!, GEMINI_BASE)
    case 'compat':
      return openaiProvider({ id: 'compat', apiKey: key ?? '', baseURL: compatBaseUrl })
  }
}

/** 從模型輸出裡挖出 JSON（容許 ```json 包起來、前後有多餘的話） */
export function parseJsonLoose<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = (fenced ? fenced[1] : text).trim()
  try {
    return JSON.parse(body) as T
  } catch {
    const start = body.search(/[[{]/)
    const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1)) as T
      } catch {
        /* 落到下面 */
      }
    }
    throw new BadJsonError('AI 回傳的不是合法的 JSON')
  }
}

const stripImages = (req: ChatRequest): ChatRequest => ({
  ...req,
  messages: req.messages.map((m) => ({ ...m, parts: m.parts.filter((p) => p.type === 'text') }))
})

/**
 * 要結構化 JSON。不支援 schema 的來源已在各自的 provider 裡退回「要求 JSON」；
 * 這裡負責：模型不能看圖就拿掉圖重試（imagesDropped），JSON 解析失敗就提醒後重試一次。
 */
export async function runJson<T>(
  r: ResolvedTask,
  req: Omit<ChatRequest, 'model'>
): Promise<{ data: T; imagesDropped: boolean }> {
  let full: ChatRequest = {
    ...req,
    model: r.task.model,
    // 給沒有原生結構化輸出的模型看的格式說明（有原生支援的模型多看一段也無妨）
    system: `${req.system}\n\n只輸出 JSON，不要任何其他文字或 Markdown，格式必須符合這個 JSON Schema：\n${JSON.stringify(req.schema)}`
  }
  let imagesDropped = false
  for (let attempt = 0; ; attempt++) {
    let text: string
    try {
      text = await r.provider.chat(full)
    } catch (e) {
      if (e instanceof ImageUnsupportedError && hasImages(full)) {
        full = stripImages(full)
        imagesDropped = true
        continue
      }
      throw e
    }
    try {
      return { data: parseJsonLoose<T>(text), imagesDropped }
    } catch (e) {
      if (attempt >= 1) throw e
      full = {
        ...full,
        messages: [
          ...full.messages,
          { role: 'assistant', parts: [{ type: 'text', text: text.slice(0, 2000) || '（空白）' }] },
          { role: 'user', parts: [{ type: 'text', text: '上面的回覆不是合法的 JSON。請只輸出符合格式的 JSON，不要加任何說明。' }] }
        ]
      }
    }
  }
}

export async function runText(r: ResolvedTask, req: Omit<ChatRequest, 'model'>): Promise<string> {
  return (await r.provider.chat({ ...req, model: r.task.model })).trim()
}

/** 把各家的錯誤轉成看得懂的中文 */
export function friendlyError(e: unknown, provider?: ProviderId, baseUrl?: string, model?: string): string {
  const label = provider ? LABEL[provider] : 'AI'
  const msg = e instanceof Error ? e.message : String(e)
  const status = (e as { status?: number }).status
  const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code
  if (e instanceof BadJsonError) return `${label} 的回覆格式不對（不是 JSON）。換一個比較大的模型通常就會好`
  if (status === 403 && provider === 'compat' && baseUrl && isOllama(baseUrl))
    return 'Ollama 拒絕擴充的連線：要先設定 OLLAMA_ORIGINS=chrome-extension://* 再重開 Ollama（README 有步驟）'
  const connFail =
    /ECONNREFUSED|ENOTFOUND|fetch failed|Failed to fetch|Connection error|network|socket hang up|EHOSTUNREACH/i.test(`${msg} ${cause ?? ''}`) && !status
  if (connFail) {
    if (provider === 'compat' && baseUrl && isOllama(baseUrl))
      return `連不上 Ollama（${baseUrl}）：請先打開 Ollama，並設定 OLLAMA_ORIGINS=chrome-extension://*（README 有步驟）`
    if (provider === 'compat' && baseUrl && isLmStudio(baseUrl)) return `連不上 LM Studio（${baseUrl}）：請在 LM Studio 開啟本機伺服器（Developer → Start Server）`
    if (provider === 'compat') return `連不上 ${baseUrl ?? 'AI 服務'}：請檢查網址，或服務有沒有開`
    return `連不到 ${label}：請檢查網路`
  }
  if (status === 401 || status === 403) return `${label} 的金鑰無效或沒有權限（到「設定」重新輸入）`
  if (status === 404) {
    if (provider === 'compat' && baseUrl && isOllama(baseUrl) && model) return `Ollama 裡沒有模型「${model}」：請先在終端機執行 ollama pull ${model}`
    return `${label} 找不到模型${model ? `「${model}」` : ''}：請到「設定」換一個`
  }
  if (status === 429) return `${label} 呼叫太頻繁或額度用完了，稍後再試${provider === 'gemini' ? '（免費額度有每分鐘、每天的上限）' : ''}`
  if (status && status >= 500) return `${label} 的伺服器出錯（${status}），稍後再試`
  if (status === 400) return `${label} 拒絕這個請求：${msg.slice(0, 160)}`
  return msg.slice(0, 200)
}

/** 設定頁的「測試連線」：送一句很短的話，看能不能回 */
export async function testTask(which: 'script' | 'ask'): Promise<LlmTestResult> {
  let r: ResolvedTask | null = null
  try {
    r = await resolveTask(which)
    const started = Date.now()
    const text = await runText(r, {
      system: '你是連線測試。',
      messages: [{ role: 'user', parts: [{ type: 'text', text: '請只回「可以」兩個字。' }] }],
      maxTokens: 50,
      effort: 'low'
    })
    return { ok: true, message: `連線成功（${r.task.model}，${((Date.now() - started) / 1000).toFixed(1)} 秒）：${text.slice(0, 20) || '（空白回覆）'}` }
  } catch (e) {
    return { ok: false, message: friendlyError(e, r?.task.provider, r?.baseUrl, r?.task.model) }
  }
}

/** 某個來源能用的模型：Ollama 讀 /api/tags（本機已下載的），其他問服務；失敗就給內建的常用清單 */
export async function listModels(id: ProviderId): Promise<ModelList> {
  const cfg = await getLlmConfig()
  try {
    if (id === 'compat' && isOllama(cfg.compatBaseUrl)) {
      const res = await fetch(new URL('/api/tags', cfg.compatBaseUrl))
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
      const data = (await res.json()) as { models?: { name: string }[] }
      return { models: (data.models ?? []).map((m) => m.name).sort(), live: true }
    }
    const provider = await makeProvider(id, cfg.compatBaseUrl)
    const models = await provider.listModels()
    return { models: models.length ? models : MODEL_PRESETS[id], live: models.length > 0 }
  } catch (e) {
    return { models: MODEL_PRESETS[id], live: false, error: friendlyError(e, id, cfg.compatBaseUrl) }
  }
}
