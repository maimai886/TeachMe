import { useEffect, useRef, useState } from 'react'
import { LECTURE_STYLES, type LectureStyle } from '@shared/types'
import { Speaker } from '../engine/speech'
import type { PlaybackPrefs } from '../engine/prefs'
import { IconVolume } from './Icons'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
/** 1 → "1"、1.25 → "1.25"、1.5 → "1.5" */
const fmt = (r: number) => String(Math.round(r * 100) / 100)

/** 播放列右邊的「播放設定」：速度、聲音、音量、語氣。改了立刻生效 */
export function PlaybackSettings(props: {
  prefs: PlaybackPrefs
  onChange: (p: PlaybackPrefs) => void
  onStyle: (s: LectureStyle) => void
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(Speaker.chineseVoices())
  const ref = useRef<HTMLDivElement>(null)
  const p = props.prefs

  useEffect(() => {
    void Speaker.whenVoicesReady().then(() => setVoices(Speaker.chineseVoices()))
  }, [])
  useEffect(() => props.onOpenChange?.(open), [open])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const set = (patch: Partial<PlaybackPrefs>) => props.onChange({ ...p, ...patch })
  const styleLabel = LECTURE_STYLES.find((s) => s.id === p.style)?.label
  const test = () => {
    const s = new Speaker()
    s.voice = voices.find((v) => v.voiceURI === p.voiceURI) ?? voices[0] ?? null
    s.rate = p.rate
    s.volume = p.volume
    void s.speak('同學好，今天我們來看這份文件。')
  }

  return (
    <div className="pb-settings" ref={ref}>
      <button className="btn ghost speed-btn" onClick={() => setOpen((o) => !o)} title="速度、聲音、語氣" aria-expanded={open}>
        <IconVolume /> <span className="speed-val">{fmt(p.rate)}x</span>
        <span className="style-val hide-narrow">{styleLabel}</span>
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="播放設定">
          <div className="pop-row">
            <div className="pop-label">
              速度 <b>{fmt(p.rate)}x</b>
            </div>
            <input type="range" min={0.5} max={2} step={0.05} value={p.rate} onChange={(e) => set({ rate: Number(e.target.value) })} />
            <div className="chips">
              {SPEEDS.map((r) => (
                <button key={r} className={`chip ${Math.abs(p.rate - r) < 0.01 ? 'on' : ''}`} onClick={() => set({ rate: r })}>
                  {r}x
                </button>
              ))}
            </div>
          </div>

          <div className="pop-row">
            <div className="pop-label">聲音</div>
            {voices.length ? (
              <div className="inline">
                <select value={p.voiceURI ?? voices[0]?.voiceURI} onChange={(e) => set({ voiceURI: e.target.value })}>
                  {voices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name}（{v.lang}）
                    </option>
                  ))}
                </select>
                <button className="btn" onClick={test}>試聽</button>
              </div>
            ) : (
              <p className="muted small">找不到中文聲音：到「系統設定 → 輔助使用 → 朗讀內容 → 系統聲音」下載中文（台灣）。</p>
            )}
          </div>

          <div className="pop-row">
            <div className="pop-label">
              音量 <b>{Math.round(p.volume * 100)}%</b>
            </div>
            <input type="range" min={0} max={1} step={0.05} value={p.volume} onChange={(e) => set({ volume: Number(e.target.value) })} />
          </div>

          <div className="pop-row">
            <div className="pop-label">語氣</div>
            <div className="style-grid">
              {LECTURE_STYLES.map((s) => (
                <button key={s.id} className={`style-opt ${p.style === s.id ? 'on' : ''}`} onClick={() => props.onStyle(s.id)} title={s.hint}>
                  <b>{s.label}</b>
                  <span>{s.hint}</span>
                </button>
              ))}
            </div>
            <p className="muted small">換語氣會重新產生講稿（之前產生過的會直接用本機的）。</p>
          </div>
        </div>
      )}
    </div>
  )
}
