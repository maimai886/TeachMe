// 小播放列（預設的樣子）：基本操作全部在這裡，不打開側邊欄也能完整使用。
// 播放／暫停、上一句／下一句、速度、原文朗讀／白話解說、開始解讀、提問、展開側邊欄。
import { useEffect, useRef, useState } from 'react'
import type { PlayerState } from '../engine/player'
import type { ReadMode } from '../shared/styles'
import { AskBox } from './Panel'
import { IconAsk, IconClose, IconNext, IconPause, IconPlay, IconPrev } from './Icons'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const fmt = (r: number) => String(Math.round(r * 100) / 100)

export function MiniBar(props: {
  st: PlayerState
  canPlay: boolean
  mode: ReadMode
  noAi: boolean
  rate: number
  /** 白話解說還沒解讀（或沒解讀完）：顯示「開始解讀」 */
  needInterpret: boolean
  running: boolean
  progress: number
  estimateText: string
  status: string
  error: string | null
  onToggle: () => void
  onPrevSentence: () => void
  onNextSentence: () => void
  onMode: (m: ReadMode) => void
  onRate: (r: number) => void
  onInterpret: () => void
  onStop: () => void
  onAsk: (q: string) => void
  onExpand: () => void
  onClose: () => void
  onDragStart: (x: number, y: number) => void
  /** 看得到的介面有多大（iframe 就設成這麼大，透明的地方才不會擋住原網頁） */
  onSize: (w: number, h: number) => void
}) {
  const { st } = props
  const [asking, setAsking] = useState(false)
  const [qaOpen, setQaOpen] = useState(true)
  const ref = useRef<HTMLDivElement>(null)
  const playing = st.status === 'playing' || st.status === 'waiting'
  const showQa = qaOpen && !!st.qa && ['asking', 'answering', 'paused'].includes(st.status)

  // 介面大小變了（展開提問框、答案卡）：通知頁面把 iframe 調成一樣大。
  // 用 ref 拿最新的回呼（第一次畫的時候面板可能還不知道自己在哪個分頁，舊的回呼送不出去）
  const onSize = useRef(props.onSize)
  onSize.current = props.onSize
  const lastSize = useRef('')
  const report = () => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const key = `${Math.ceil(r.width)}x${Math.ceil(r.height)}`
    if (key === lastSize.current) return
    lastSize.current = key
    onSize.current(Math.ceil(r.width), Math.ceil(r.height))
  }
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(report)
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  // 分頁資訊晚到時（回呼換了）再報一次
  useEffect(() => {
    lastSize.current = ''
    report()
  }, [props.onSize])
  useEffect(() => setQaOpen(true), [st.qa?.question])

  const nextRate = () => {
    const i = SPEEDS.findIndex((r) => Math.abs(r - props.rate) < 0.01)
    props.onRate(SPEEDS[(i + 1) % SPEEDS.length])
  }

  return (
    <div className="mini" ref={ref}>
      {showQa && st.qa && (
        <div className="mini-card">
          <button className="icon-btn small mini-card-close" onClick={() => setQaOpen(false)} aria-label="關閉">
            <IconClose size={14} />
          </button>
          <div className="q">{st.qa.question}</div>
          <div className="a">{st.status === 'asking' ? <span className="muted">思考中…</span> : st.qa.answer}</div>
        </div>
      )}
      {(props.error || st.error) && <div className="mini-card error">{props.error ?? st.error}</div>}
      {asking && (
        <AskBox
          busy={st.status === 'asking'}
          onClose={() => setAsking(false)}
          onSubmit={(q) => {
            props.onAsk(q)
            setAsking(false)
          }}
        />
      )}
      <div className="mini-bar">
        <span
          className="grip"
          title="拖動"
          onPointerDown={(e) => {
            e.preventDefault()
            props.onDragStart(e.clientX, e.clientY)
          }}
        >
          ⋮⋮
        </span>
        <button className="icon-btn" onClick={props.onPrevSentence} disabled={st.status === 'idle'} title="上一句" aria-label="上一句">
          <IconPrev size={16} />
        </button>
        <button className="play-btn mini-play" onClick={props.onToggle} disabled={!props.canPlay && st.status === 'idle'} aria-label={playing ? '暫停' : '播放'}>
          {playing ? <IconPause size={18} /> : <IconPlay size={18} />}
        </button>
        <button className="icon-btn" onClick={props.onNextSentence} disabled={st.status === 'idle'} title="下一句" aria-label="下一句">
          <IconNext size={16} />
        </button>
        <div className="mode-switch mini-mode" role="radiogroup" aria-label="講法">
          <button className={props.mode === 'original' ? 'on' : ''} onClick={() => props.onMode('original')} title="逐字唸原文，不用 AI">
            原文
          </button>
          <button
            className={props.mode === 'explain' ? 'on' : ''}
            onClick={() => props.onMode('explain')}
            disabled={props.noAi}
            title={props.noAi ? '要先設定 AI 才能白話解說' : '白話解說'}
          >
            解說
          </button>
        </div>
        <button className="btn ghost mini-rate" onClick={nextRate} title="速度（點一下切換）">
          {fmt(props.rate)}x
        </button>
        {props.mode === 'explain' &&
          (props.running ? (
            <button className="btn mini-interpret" onClick={props.onStop} title="停止解讀（已經回來的會留著）">
              停止 {Math.round(props.progress * 100)}%
            </button>
          ) : (
            props.needInterpret && (
              <button className="btn primary mini-interpret" onClick={props.onInterpret} title={props.estimateText}>
                開始解讀
              </button>
            )
          ))}
        <span className="mini-status" title={props.status}>
          {props.status}
        </span>
        <button className="icon-btn" onClick={() => setAsking((a) => !a)} title="提問（/）" aria-label="提問">
          <IconAsk size={16} />
        </button>
        <button className="icon-btn" onClick={props.onExpand} title="打開側邊欄（詳細設定、重點、圖片）" aria-label="打開側邊欄">
          ⇤
        </button>
        <button className="icon-btn" onClick={props.onClose} title="關閉 TeachMe" aria-label="關閉">
          <IconClose size={16} />
        </button>
      </div>
    </div>
  )
}
