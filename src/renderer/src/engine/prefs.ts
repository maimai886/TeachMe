// 播放設定：存在這台電腦（localStorage），讀不到就用預設值
import type { LectureStyle } from '@shared/types'
import { Speaker } from './speech'

export interface PlaybackPrefs {
  voiceURI: string | null
  rate: number
  volume: number
  style: LectureStyle
}

const KEY = 'teachme.playback'
const DEFAULTS: PlaybackPrefs = { voiceURI: null, rate: 1, volume: 1, style: 'standard' }

export function loadPrefs(): PlaybackPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    // 舊版只存了聲音和語速
    const old = raw ? null : JSON.parse(localStorage.getItem('teachme.voice') ?? 'null')
    return { ...DEFAULTS, ...(old ?? {}), ...(raw ?? {}) }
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

/** 依設定找聲音；找不到就用中文（台灣優先）的第一個 */
export function pickVoice(voiceURI: string | null): SpeechSynthesisVoice | null {
  const voices = Speaker.chineseVoices()
  return voices.find((v) => v.voiceURI === voiceURI) ?? voices[0] ?? null
}
