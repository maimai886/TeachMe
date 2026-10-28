// 本機儲存：講稿快取（userData/lectures/<docKey>.json）和 API 金鑰（userData/settings.json，能加密就加密）。
import { app, safeStorage } from 'electron'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { KeyStatus, Lecture } from '@shared/types'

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
  /** safeStorage 加密後的 base64；safeStorage 不能用時存明文 */
  apiKey?: string
  apiKeyEncrypted?: boolean
}

export async function getSettingsKey(): Promise<string | null> {
  const s = await readJson<Settings>(settingsPath())
  if (!s?.apiKey) return null
  if (!s.apiKeyEncrypted) return s.apiKey
  try {
    return safeStorage.decryptString(Buffer.from(s.apiKey, 'base64'))
  } catch {
    return null
  }
}

export async function setSettingsKey(key: string): Promise<void> {
  const s = (await readJson<Settings>(settingsPath())) ?? {}
  const trimmed = key.trim()
  if (!trimmed) {
    delete s.apiKey
    delete s.apiKeyEncrypted
  } else if (safeStorage.isEncryptionAvailable()) {
    s.apiKey = safeStorage.encryptString(trimmed).toString('base64')
    s.apiKeyEncrypted = true
  } else {
    s.apiKey = trimmed
    s.apiKeyEncrypted = false
  }
  await mkdir(dir(), { recursive: true })
  await writeJson(settingsPath(), s)
}

/** App 設定裡的金鑰優先，其次是環境變數 ANTHROPIC_API_KEY */
export async function resolveApiKey(): Promise<{ key: string | null; status: KeyStatus }> {
  if (FAKE_LLM) return { key: 'fake', status: { hasKey: true, source: 'fake' } }
  const fromSettings = await getSettingsKey()
  if (fromSettings) return { key: fromSettings, status: { hasKey: true, source: 'settings' } }
  const fromEnv = process.env.ANTHROPIC_API_KEY?.trim()
  if (fromEnv) return { key: fromEnv, status: { hasKey: true, source: 'env' } }
  return { key: null, status: { hasKey: false, source: 'none' } }
}
