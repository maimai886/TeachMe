import { useEffect, useRef, useState } from 'react'
import { DETAILS, STYLES, type ReadMode } from '../shared/styles'
import { Speaker, type Voice } from '../engine/speech'
import type { HighlightUnit, PlaybackPrefs } from '../engine/prefs'
import { IconVolume } from './Icons'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const fmt = (r: number) => String(Math.round(r * 100) / 100)
const HIGHLIGHTS: { id: HighlightUnit; label: string }[] = [
  { id: 'paragraph', label: '段落' },
  { id: 'clause', label: '標點分句' },
  { id: 'word', label: '逐字' }
]
const voiceLabel = (v: Voice) => `${v.name}${v.remote ? '（線上）' : ''}${v.wordEvents ? '' : '・推算對位'}`

/** 講法切換：白話解說／原文朗讀 */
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
        title="逐字唸原文，不用 AI"
      >
        原文朗讀
      </button>
    </div>
  )
}

function VoiceSelect(props: {
  label: string
  voices: Voice[]
  value: string | null
  onChange: (v: string) => void
  sample: string
  prefs: PlaybackPrefs
}) {
  const test = () => {
    const v = props.voices.find((x) => x.name === props.value) ?? props.voices[0] ?? null
    void new Speaker().speak(props.sample, { voice: v, rate: props.prefs.rate, volume: props.prefs.volume })
  }
  return (
    <div className="pop-row">
      <div className="pop-label">{props.label}</div>
      <div className="inline">
        <select value={props.value ?? props.voices[0]?.name ?? ''} onChange={(e) => props.onChange(e.target.value)}>
          {props.voices.map((v) => (
            <option key={v.name} value={v.name}>
              {voiceLabel(v)}
            </option>
          ))}
        </select>
        <button className="btn" onClick={test}>
          試聽
        </button>
      </div>
    </div>
  )
}

/** 播放列上的設定：速度、聲音（繁／簡）、音量、高亮單位、講解風格、詳細程度、暫停鍵 */
export function PlaybackSettings(props: { prefs: PlaybackPrefs; noAi: boolean; onChange: (p: PlaybackPrefs) => void }) {
  const [open, setOpen] = useState(false)
  const [voices, setVoices] = useState<Voice[]>([])
  const [custom, setCustom] = useState(props.prefs.customStyle)
  const ref = useRef<HTMLDivElement>(null)
  const p = props.prefs

  useEffect(() => {
    void Speaker.voices().then(setVoices)
  }, [])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const set = (patch: Partial<PlaybackPrefs>) => props.onChange({ ...p, ...patch })
  const tw = voices.filter((v) => !/CN|Hans/i.test(v.lang))
  const cn = voices.filter((v) => /CN|Hans/i.test(v.lang))
  const explain = p.mode === 'explain' && !props.noAi

  return (
    <div className="pb-settings" ref={ref}>
      <button className="btn ghost speed-btn" onClick={() => setOpen((o) => !o)} title="速度、聲音、高亮、講解風格" aria-expanded={open}>
        <IconVolume /> <span className="speed-val">{fmt(p.rate)}x</span>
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
            <div className="pop-label">簡體內容怎麼唸</div>
            <div className="chips">
              <button className={`chip ${p.scriptMode === 'auto' ? 'on' : ''}`} onClick={() => set({ scriptMode: 'auto' })}>
                自動配聲音
              </button>
              <button className={`chip ${p.scriptMode === 's2t' ? 'on' : ''}`} onClick={() => set({ scriptMode: 's2t' })}>
                轉繁體用台灣聲音
              </button>
            </div>
            <p className="muted small">簡體配簡體的聲音、繁體配台灣的聲音，斷詞才不會怪。</p>
          </div>
          {tw.length > 0 && (
            <VoiceSelect label="台灣（繁體）聲音" voices={tw} value={p.voiceTW} onChange={(v) => set({ voiceTW: v })} sample="這是目前的聲音和速度。" prefs={p} />
          )}
          {p.scriptMode === 'auto' && cn.length > 0 && (
            <VoiceSelect label="簡體聲音" voices={cn} value={p.voiceCN} onChange={(v) => set({ voiceCN: v })} sample="这是目前的声音和速度。" prefs={p} />
          )}
          {!voices.length && <p className="muted small">找不到中文聲音。macOS：系統設定 → 輔助使用 → 朗讀內容 → 系統聲音 → 下載中文聲音。</p>}
          <label className="toggle">
            <input type="checkbox" checked={p.showSubtitles} onChange={(e) => set({ showSubtitles: e.target.checked })} />
            <span>
              <b>在側邊欄顯示字幕</b>
              <em>唸到哪裡主要看原頁的高亮</em>
            </span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={p.subtitleTraditional} onChange={(e) => set({ subtitleTraditional: e.target.checked })} />
            <span>
              <b>字幕轉成繁體</b>
            </span>
          </label>

          <div className="pop-row">
            <div className="pop-label">
              音量 <b>{Math.round(p.volume * 100)}%</b>
            </div>
            <input type="range" min={0} max={1} step={0.05} value={p.volume} onChange={(e) => set({ volume: Number(e.target.value) })} />
          </div>

          <div className="pop-row">
            <div className="pop-label">原文高亮</div>
            <div className="chips">
              {HIGHLIGHTS.map((h) => (
                <button key={h.id} className={`chip ${p.highlight === h.id ? 'on' : ''}`} onClick={() => set({ highlight: h.id })}>
                  {h.label}
                </button>
              ))}
            </div>
          </div>

          {explain && (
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
                    <textarea value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="例如：像新聞主播一樣客觀、句子短、先講結論" rows={3} />
                    <button className="btn primary" disabled={custom.trim() === p.customStyle.trim()} onClick={() => set({ customStyle: custom.trim() })}>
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
                <p className="muted small">換風格或詳細程度要重新解讀（解讀過的直接用本機的）。</p>
              </div>
            </>
          )}

          <div className="pop-row">
            <div className="pop-label">暫停／繼續的按鍵</div>
            <div className="chips">
              {[
                [' ', '空白鍵'],
                ['k', 'K'],
                ['p', 'P']
              ].map(([k, label]) => (
                <button key={k} className={`chip ${p.toggleKey === k ? 'on' : ''}`} onClick={() => set({ toggleKey: k })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
