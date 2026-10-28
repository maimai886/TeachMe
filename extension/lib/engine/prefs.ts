// 播放和講解設定：存在 chrome.storage.local（不同步到雲端）
import { DEFAULT_OPTIONS, STYLES, type LessonOptions } from '../shared/styles'
import type { Scope } from '../shared/types'

export type HighlightUnit = 'paragraph' | 'clause' | 'word'
/** 聲音怎麼配：自動（簡體配 zh-CN、繁體配 zh-TW）、都用台灣聲音並把簡體轉繁體再唸 */
export type ScriptMode = 'auto' | 's2t'

export interface PlaybackPrefs extends LessonOptions {
  /** 唸繁體（和沒有中文的內容）用的聲音 */
  voiceTW: string | null
  /** 唸簡體用的聲音 */
  voiceCN: string | null
  scriptMode: ScriptMode
  /** 字幕也轉成繁體 */
  subtitleTraditional: boolean
  rate: number
  volume: number
  highlight: HighlightUnit
  toggleKey: string
  scopes: Scope[]
  /** 側邊欄的字幕（預設關：唸到哪裡主要看原頁的高亮） */
  showSubtitles: boolean
  /** 預設範圍補上逐段解說的遷移做過了 */
  scopesMigrated?: boolean
}

const KEY = 'teachme.playback'
export const DEFAULT_PREFS: PlaybackPrefs = {
  ...DEFAULT_OPTIONS,
  voiceTW: null,
  voiceCN: null,
  scriptMode: 'auto',
  subtitleTraditional: false,
  rate: 1,
  volume: 1,
  highlight: 'clause',
  toggleKey: ' ',
  scopes: ['summary', 'paragraphs'],
  showSubtitles: false
}

export async function loadPrefs(): Promise<PlaybackPrefs> {
  const raw = ((await chrome.storage.local.get(KEY))[KEY] ?? {}) as Partial<PlaybackPrefs>
  const p = { ...DEFAULT_PREFS, ...raw }
  if (!STYLES.some((s) => s.id === p.style)) p.style = DEFAULT_PREFS.style
  // 舊設定只勾了全頁重點：解讀完 ▶ 沒東西可播。補上逐段解說（只補一次，之後使用者取消就照他的）
  if (!raw.scopesMigrated) {
    if (!p.scopes.includes('paragraphs')) p.scopes = [...p.scopes, 'paragraphs']
    p.scopesMigrated = true
    savePrefs(p)
  }
  return p
}

export function savePrefs(p: PlaybackPrefs): void {
  void chrome.storage.local.set({ [KEY]: p })
}

export const lessonOptions = (p: PlaybackPrefs): LessonOptions => ({
  mode: p.mode,
  style: p.style,
  detail: p.detail,
  customStyle: p.customStyle,
  originalExtras: p.originalExtras
})
