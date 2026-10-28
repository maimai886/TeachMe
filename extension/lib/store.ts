// 擴充的儲存：AI 設定和金鑰放 chrome.storage.local（只存在這台電腦的這個 Chrome，不同步到雲端），
// 解讀結果（講稿）放 IndexedDB（可以很大）。
import type { Interpretation, KeyStatus, LlmSettingsPatch, LlmTask, ProviderId } from './shared/types'

export const DEFAULT_LLM = {
  script: { provider: 'anthropic', model: 'claude-sonnet-5-5' } as LlmTask,
  ask: { provider: 'anthropic', model: 'claude-haiku-5-5' } as LlmTask,
  compatBaseUrl: 'http://localhost:11434/v1'
}

interface Stored {
  llm?: { script?: LlmTask; ask?: LlmTask; compatBaseUrl?: string }
  keys?: Partial<Record<ProviderId, string>>
  /** 開發測試用：把 OpenAI／Gemini 指到本機假伺服器 */
  devBaseUrls?: { openai?: string; gemini?: string }
  /** 開發測試用：不呼叫 AI，用假資料（和桌面版的 TEACHME_FAKE_LLM 一樣） */
  fakeLlm?: boolean
}

async function read(): Promise<Stored> {
  return (await chrome.storage.local.get(['llm', 'keys', 'devBaseUrls', 'fakeLlm'])) as Stored
}

export async function isFakeLlm(): Promise<boolean> {
  return !!(await read()).fakeLlm
}

export async function devBaseUrls(): Promise<Stored['devBaseUrls']> {
  return (await read()).devBaseUrls
}

export async function getLlmConfig(): Promise<{ script: LlmTask; ask: LlmTask; compatBaseUrl: string }> {
  const l = (await read()).llm ?? {}
  return {
    script: l.script ?? DEFAULT_LLM.script,
    ask: l.ask ?? DEFAULT_LLM.ask,
    compatBaseUrl: l.compatBaseUrl ?? DEFAULT_LLM.compatBaseUrl
  }
}

export async function setLlmConfig(patch: LlmSettingsPatch): Promise<void> {
  const s = await read()
  await chrome.storage.local.set({ llm: { ...s.llm, ...patch } })
}

export async function setProviderKey(p: ProviderId, key: string): Promise<void> {
  const keys = { ...(await read()).keys }
  if (key.trim()) keys[p] = key.trim()
  else delete keys[p]
  await chrome.storage.local.set({ keys })
}

export async function resolveKey(p: ProviderId): Promise<{ key: string | null; source: 'settings' | 'none' }> {
  const k = (await read()).keys?.[p]
  return k ? { key: k, source: 'settings' } : { key: null, source: 'none' }
}

/** 講稿用的 AI 能不能用（本機相容服務不需要金鑰） */
export async function scriptKeyStatus(): Promise<KeyStatus> {
  if (await isFakeLlm()) return { hasKey: true }
  const { script } = await getLlmConfig()
  if (script.provider === 'compat') return { hasKey: true }
  return { hasKey: (await resolveKey(script.provider)).source !== 'none' }
}

// ---------- IndexedDB：解讀結果 ----------

const DB = 'teachme'
const STORE = 'interpretations'

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export interface CachedInterpretation {
  /** 頁面＋範圍＋風格＋詳細程度＋模型 */
  key: string
  result: Interpretation
  /** 已經完成的段落 id（中途停止的話，下次接著做沒做完的） */
  covered: string[]
  complete: boolean
  model: string
  updatedAt: string
  fingerprint: string
}

export async function loadCache(key: string): Promise<CachedInterpretation | null> {
  const d = await db()
  return new Promise((resolve) => {
    const req = d.transaction(STORE).objectStore(STORE).get(key)
    req.onsuccess = () => resolve((req.result as CachedInterpretation) ?? null)
    req.onerror = () => resolve(null)
  })
}

export async function saveCache(v: CachedInterpretation): Promise<void> {
  const d = await db()
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(v, v.key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}
