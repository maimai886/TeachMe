import { useEffect, useState } from 'react'
import type { KeyStatus } from '@shared/types'
import { Speaker } from '../engine/speech'

const PREFS_KEY = 'teachme.voice'

export function loadVoicePrefs(): { voice: SpeechSynthesisVoice | null; rate: number } {
  let saved: { voiceURI?: string; rate?: number } = {}
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
  } catch {
    /* 沒存過 */
  }
  const voices = Speaker.chineseVoices()
  const voice = voices.find((v) => v.voiceURI === saved.voiceURI) ?? voices[0] ?? null
  return { voice, rate: saved.rate ?? 1 }
}

export function Settings(props: {
  keyStatus: KeyStatus | null
  onKeyStatus: (s: KeyStatus) => void
  onVoice: (voice: SpeechSynthesisVoice | null, rate: number) => void
  onClose: () => void
}) {
  const [key, setKey] = useState('')
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voiceURI, setVoiceURI] = useState('')
  const [rate, setRate] = useState(1)

  useEffect(() => {
    void Speaker.whenVoicesReady().then(() => {
      const p = loadVoicePrefs()
      setVoices(Speaker.chineseVoices())
      setVoiceURI(p.voice?.voiceURI ?? '')
      setRate(p.rate)
    })
  }, [])

  const saveVoice = (uri: string, r: number) => {
    setVoiceURI(uri)
    setRate(r)
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ voiceURI: uri, rate: r }))
    } catch {
      /* 存不了就只用這次 */
    }
    props.onVoice(voices.find((v) => v.voiceURI === uri) ?? null, r)
  }

  const test = () => {
    const s = new Speaker()
    s.voice = voices.find((v) => v.voiceURI === voiceURI) ?? null
    s.rate = rate
    void s.speak('同學好，今天我們來看這份文件。')
  }

  const saveKey = async (value: string) => {
    props.onKeyStatus(await window.teachme.setApiKey(value))
    setKey('')
  }

  const src = props.keyStatus?.source
  return (
    <div className="modal-bg" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>設定</h2>

        <section>
          <h3>Claude API 金鑰</h3>
          <p className="muted">
            目前：{src === 'settings' ? '已存在 App 設定（加密）' : src === 'env' ? '使用環境變數 ANTHROPIC_API_KEY' : src === 'fake' ? '測試模式（TEACHME_FAKE_LLM=1，不呼叫 API）' : '沒有金鑰'}
          </p>
          <div className="row">
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" />
            <button className="primary" disabled={!key.trim()} onClick={() => saveKey(key)}>
              儲存
            </button>
            {src === 'settings' && <button onClick={() => saveKey('')}>清除</button>}
          </div>
        </section>

        <section>
          <h3>聲音</h3>
          {voices.length === 0 ? (
            <p className="muted">找不到中文聲音。到「系統設定 → 輔助使用 → 朗讀內容 → 系統聲音」下載中文（台灣）聲音。</p>
          ) : (
            <div className="row">
              <select value={voiceURI} onChange={(e) => saveVoice(e.target.value, rate)}>
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}（{v.lang}）
                  </option>
                ))}
              </select>
              <button onClick={test}>試聽</button>
            </div>
          )}
          <div className="row">
            <label>
              語速 {rate.toFixed(1)}×
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.1}
                value={rate}
                onChange={(e) => saveVoice(voiceURI, Number(e.target.value))}
              />
            </label>
          </div>
        </section>

        <div className="row end">
          <button onClick={props.onClose}>關閉</button>
        </div>
      </div>
    </div>
  )
}
