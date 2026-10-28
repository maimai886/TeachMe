import { useEffect, useRef, useState } from 'react'
import { DETAILS, STYLES, type ReadMode } from '@shared/styles'
import { Speaker } from '../engine/speech'
import type { PlaybackPrefs } from '../engine/prefs'
import { IconVolume } from './Icons'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
/** 1 → "1"、1.25 → "1.25"、1.5 → "1.5" */
const fmt = (r: number) => String(Math.round(r * 100) / 100)

/** 播放列上的模式切換：白話解說／原文朗讀 */
export function ModeSwitch(props: { mode: ReadMode; noAi: boolean; onChange: (m: ReadMode) => void }) {
  return (
    <div className="mode-switch" role="radiogroup" aria-label="講法">
      <button
        role="radio"
        aria-checked={props.mode === 'explain'}
        className={props.mode === 'explain' ? 'on' : ''}
        onClick={() => props.onChange('explain')}
        disabled={props.noAi}
        title={props.noAi ? '要先設定 AI 才能白話解說' : '用自己的話把原文意思講清楚'}
      >
        白話解說
      </button>
      <button
        role="radio"
        aria-checked={props.mode === 'original'}
        className={props.mode === 'original' ? 'on' : ''}
        onClick={() => props.onChange('original')}
        title="逐字唸原文"
      >
        原文朗讀
      </button>
    </div>
  )
}

/** 播放列右邊的設定：速度、聲音、音量、講解風格、詳細程度、原文朗讀的補充。改了立刻生效 */
export function PlaybackSettings(props: {
  prefs: PlaybackPrefs
  noAi: boolean
  onChange: (p: PlaybackPrefs) => void
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(Speaker.chineseVoices())
  const [custom, setCustom] = useState(props.prefs.customStyle)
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
  const styleLabel = STYLES.find((s) => s.id === p.style)?.label
  const test = () => {
    const s = new Speaker()
    s.voice = voices.find((v) => v.voiceURI === p.voiceURI) ?? voices[0] ?? null
    s.rate = p.rate
    s.volume = p.volume
    void s.speak('這是目前的聲音和速度。')
  }
  const explain = p.mode === 'explain' && !props.noAi

  return (
    <div className="pb-settings" ref={ref}>
      <button className="btn ghost speed-btn" onClick={() => setOpen((o) => !o)} title="速度、聲音、講解風格" aria-expanded={open}>
        <IconVolume /> <span className="speed-val">{fmt(p.rate)}x</span>
        {explain && <span className="style-val hide-narrow">{styleLabel}</span>}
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
                <button className="btn" onClick={test}>
                  試聽
                </button>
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

          {explain ? (
            <>
              <div className="pop-row">
                <div className="pop-label">講解風格</div>
                <div className="style-grid">
                  {STYLES.map((s) => (
                    <button key={s.id} className={`style-opt ${p.style === s.id ? 'on' : ''}`} onClick={() => set({ style: s.id })} title={s.hint}>
                      <b>{s.label}</b>
                      <span>{s.hint}</span>
                    </button>
                  ))}
                </div>
                {p.style === 'custom' && (
                  <div className="custom-style">
                    <textarea
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      placeholder="例如：像新聞主播一樣客觀、句子短、先講結論"
                      rows={3}
                    />
                    <button
                      className="btn primary"
                      disabled={custom.trim() === p.customStyle.trim()}
                      onClick={() => set({ customStyle: custom.trim() })}
                    >
                      套用
                    </button>
                  </div>
                )}
              </div>
              <div className="pop-row">
                <div className="pop-label">詳細程度</div>
                <div className="chips">
                  {DETAILS.map((d) => (
                    <button key={d.id} className={`chip ${p.detail === d.id ? 'on' : ''}`} onClick={() => set({ detail: d.id })}>
                      {d.label}
                    </button>
                  ))}
                </div>
                <p className="muted small">換風格或詳細程度會換一份講稿（產生過的直接用本機的），從目前這段接著播。</p>
              </div>
            </>
          ) : (
            <div className="pop-row">
              <label className={`toggle ${props.noAi ? 'disabled' : ''}`}>
                <input
                  type="checkbox"
                  checked={p.originalExtras && !props.noAi}
                  disabled={props.noAi}
                  onChange={(e) => set({ originalExtras: e.target.checked })}
                />
                <span>
                  <b>難懂處補充</b>
                  <em>{props.noAi ? '要先設定 AI' : '唸完原文後，AI 為難懂的地方補一兩句'}</em>
                </span>
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
