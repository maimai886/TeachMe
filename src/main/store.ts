// 本機儲存：講稿快取（userData/lectures/<docKey>.json）和 API 金鑰（userData/settings.json，能加密就加密）。
import { app, safeStorage } from 'electron'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { KeyStatus, Lecture } from '@shared/types'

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

export async function loadLecture(docKey: string): Promise<Lecture | null> {
  return readJson<Lecture>(join(lectureDir(), `${safeName(docKey)}.json`))
}

export async function saveLecture(lecture: Lecture): Promise<void> {
  await mkdir(lectureDir(), { recursive: true })
  await writeJson(join(lectureDir(), `${safeName(lecture.docKey)}.json`), lecture)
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
  const fromSettings = await getSettingsKey()
  if (fromSettings) return { key: fromSettings, status: { hasKey: true, source: 'settings' } }
  const fromEnv = process.env.ANTHROPIC_API_KEY?.trim()
  if (fromEnv) return { key: fromEnv, status: { hasKey: true, source: 'env' } }
  return { key: null, status: { hasKey: false, source: 'none' } }
}
