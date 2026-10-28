// 本機儲存：講稿快取（userData/lectures/），以及 AI 來源設定和各家金鑰（userData/settings.json，金鑰用 safeStorage 加密）。
import { app, safeStorage } from 'electron'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { KeyStatus, Lecture, LlmSettingsPatch, LlmTask, ProviderId } from '@shared/types'

/** 測試模式：不呼叫 Claude，講稿和回答用假資料（見 claude.ts） */
export const FAKE_LLM = process.env.TEACHME_FAKE_LLM === '1'
export const FAKE_MODEL = 'fake'

const dir = () => app.getPath('userData')
const lectureDir = () => join(dir(), 'lectures')
const settingsPath = () => join(dir(), 'settings.json')

async function writeJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await rename(tmp, path)
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

const safeName = (docKey: string) => docKey.replace(/[^a-zA-Z0-9_-]/g, '_')

/** 一份文件的一個變體（語氣、AI 來源…）存成一個檔 */
const lecturePath = (docKey: string, variant: string) => join(lectureDir(), `${safeName(`${docKey}--${variant}`)}.json`)

export async function loadLecture(docKey: string, variant: string): Promise<Lecture | null> {
  const l = await readJson<Lecture>(lecturePath(docKey, variant))
  // 測試模式的假講稿和真的講稿互不沿用
  return l && (l.model === FAKE_MODEL) === FAKE_LLM ? l : null
}

export async function saveLecture(lecture: Lecture): Promise<void> {
  await mkdir(lectureDir(), { recursive: true })
  await writeJson(lecturePath(lecture.docKey, lecture.variant), lecture)
}

interface Settings {
  /** 舊版只存 Claude 的金鑰（safeStorage 加密後的 base64；safeStorage 不能用時存明文） */
  apiKey?: string
  apiKeyEncrypted?: boolean
  /** 各家的金鑰，格式同上 */
  keys?: Partial<Record<ProviderId, { value: string; encrypted: boolean }>>
  llm?: { script?: LlmTask; ask?: LlmTask; compatBaseUrl?: string }
}

export const DEFAULT_LLM = {
  script: { provider: 'anthropic', model: 'claude-sonnet-5-5' } as LlmTask,
  ask: { provider: 'anthropic', model: 'claude-haiku-5-5' } as LlmTask,
  compatBaseUrl: 'http://localhost:11434/v1'
}

/** 環境變數裡的金鑰 */
const ENV_KEYS: Record<ProviderId, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  compat: ['TEACHME_COMPAT_API_KEY']
}

const readSettings = async () => (await readJson<Settings>(settingsPath())) ?? {}

async function writeSettings(s: Settings): Promise<void> {
  await mkdir(dir(), { recursive: true })
  await writeJson(settingsPath(), s)
}

function decrypt(v: { value: string; encrypted: boolean }): string | null {
  if (!v.encrypted) return v.value
  try {
    return safeStorage.decryptString(Buffer.from(v.value, 'base64'))
  } catch {
    return null
  }
}

function storedKey(s: Settings, p: ProviderId): string | null {
  const v = s.keys?.[p]
  if (v) return decrypt(v)
  if (p === 'anthropic' && s.apiKey) return decrypt({ value: s.apiKey, encrypted: !!s.apiKeyEncrypted })
  return null
}

export async function setProviderKey(p: ProviderId, key: string): Promise<void> {
  const s = await readSettings()
  const trimmed = key.trim()
  s.keys ??= {}
  if (!trimmed) delete s.keys[p]
  else if (safeStorage.isEncryptionAvailable())
    s.keys[p] = { value: safeStorage.encryptString(trimmed).toString('base64'), encrypted: true }
  else s.keys[p] = { value: trimmed, encrypted: false }
  if (p === 'anthropic') {
    delete s.apiKey
    delete s.apiKeyEncrypted
  }
  await writeSettings(s)
}

/** App 設定裡的金鑰優先，其次是環境變數 */
export async function resolveKey(p: ProviderId): Promise<{ key: string | null; source: 'settings' | 'env' | 'none' }> {
  const fromSettings = storedKey(await readSettings(), p)
  if (fromSettings) return { key: fromSettings, source: 'settings' }
  for (const name of ENV_KEYS[p]) {
    const v = process.env[name]?.trim()
    if (v) return { key: v, source: 'env' }
  }
  return { key: null, source: 'none' }
}

export async function getLlmConfig(): Promise<{ script: LlmTask; ask: LlmTask; compatBaseUrl: string }> {
  const l = (await readSettings()).llm ?? {}
  return {
    script: l.script ?? DEFAULT_LLM.script,
    ask: l.ask ?? DEFAULT_LLM.ask,
    compatBaseUrl: l.compatBaseUrl ?? DEFAULT_LLM.compatBaseUrl
  }
}

export async function setLlmConfig(patch: LlmSettingsPatch): Promise<void> {
  const s = await readSettings()
  s.llm = { ...s.llm, ...patch }
  await writeSettings(s)
}

/** 講稿用的 AI 能不能用（給畫面上的「尚未設定金鑰」提示） */
export async function scriptKeyStatus(): Promise<KeyStatus> {
  if (FAKE_LLM) return { hasKey: true, source: 'fake' }
  const { script } = await getLlmConfig()
  if (script.provider === 'compat') return { hasKey: true, source: 'settings' } // 本機服務不需要金鑰
  const { source } = await resolveKey(script.provider)
  return { hasKey: source !== 'none', source }
}
