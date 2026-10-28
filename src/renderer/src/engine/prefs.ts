// 播放和講解設定：存在這台電腦（localStorage），讀不到就用預設值
import { DEFAULT_OPTIONS, STYLES, type LessonOptions } from '@shared/styles'
import { Speaker } from './speech'

export interface PlaybackPrefs extends LessonOptions {
  voiceURI: string | null
  rate: number
  volume: number
}

const KEY = 'teachme.playback'
const DEFAULTS: PlaybackPrefs = { voiceURI: null, rate: 1, volume: 1, ...DEFAULT_OPTIONS }

/** 舊版的「語氣」換成新的風格＋詳細程度 */
const OLD_STYLE: Record<string, Partial<LessonOptions>> = {
  casual: { style: 'friend' },
  standard: { style: 'plain' },
  concise: { style: 'concise', detail: 'short' },
  deep: { style: 'plain', detail: 'detailed' }
}

export function loadPrefs(): PlaybackPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? {}
    const p: PlaybackPrefs = { ...DEFAULTS, ...raw, ...(OLD_STYLE[raw.style] ?? {}) }
    if (!STYLES.some((s) => s.id === p.style)) p.style = DEFAULTS.style
    return p
  } catch {
    return { ...DEFAULTS }
  }
}

export function savePrefs(p: PlaybackPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    /* 存不了就只用這次 */
  }
}

export const lessonOptions = (p: PlaybackPrefs): LessonOptions => ({
  mode: p.mode,
  style: p.style,
  detail: p.detail,
  customStyle: p.customStyle,
  originalExtras: p.originalExtras
})

/** 依設定找聲音；找不到就用中文（台灣優先）的第一個 */
export function pickVoice(voiceURI: string | null): SpeechSynthesisVoice | null {
  const voices = Speaker.chineseVoices()
  return voices.find((v) => v.voiceURI === voiceURI) ?? voices[0] ?? null
}
