// 小播放列（預設的樣子）：基本操作全部在這裡，不打開側邊欄也能完整使用。
// 播放／暫停、上一句／下一句、速度、原文朗讀／白話解說、開始解讀、提問、展開側邊欄。
// 提問直接在播放列裡打字（播放控制收成一個小按鈕），回答唸出來，文字顯示在播放列上方的字幕條。
import { useEffect, useRef, useState } from 'react'
import type { PlayerState } from '../engine/player'
import type { ReadMode } from '../shared/styles'
import type { Coverage } from '../shared/types'
import { CoverageMenu, useVoiceInput } from './Panel'
import { IconAsk, IconClose, IconNext, IconPause, IconPlay, IconPrev, IconSend } from './Icons'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const fmt = (r: number) => String(Math.round(r * 100) / 100)
/** 回答唸完後字幕條還留多久才淡出 */
const SUB_LINGER_MS = 2500

export function MiniBar(props: {
  st: PlayerState
  mode: ReadMode
  noAi: boolean
  rate: number
  /** 不能播的原因和修正動作（▶ 不會沒理由地變灰：滑上去看原因，按下去就做修正動作） */
  playHint: { reason: string; fixLabel?: string } | null
  /** 白話解說還沒解讀（或沒解讀完）：顯示「開始解讀」 */
  needInterpret: boolean
  /** 解讀範圍（預設全頁解讀；「開始解讀」旁的小箭頭可以改） */
  coverage: Coverage
  onCoverage: (c: Coverage) => void
  running: boolean
  progress: number
  estimateText: string
  status: string
  error: string | null
  /** 提問模式（💬、/ 鍵打開；Enter 送出、Esc 還原） */
  asking: boolean
  onAsking: (a: boolean) => void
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
  const { st, asking } = props
  const ref = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const subRef = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState('')
  const [menu, setMenu] = useState(false)
  /** 切到提問模式前播放列的寬度：提問時維持一樣寬，不跳動 */
  const [barWidth, setBarWidth] = useState<number | null>(null)
  const playing = st.status === 'playing' || st.status === 'waiting'
  const blocked = !!props.playHint && st.status === 'idle'

  // 介面大小變了（提問、字幕條）：通知頁面把 iframe 調成一樣大。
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

  useEffect(() => {
    if (asking) inputRef.current?.focus()
    else setBarWidth(null)
  }, [asking])
  const openAsk = () => {
    setBarWidth(barRef.current?.getBoundingClientRect().width ?? null)
    props.onAsking(true)
  }
  // App 用 / 鍵打開時也記下寬度
  useEffect(() => {
    if (asking && barWidth === null) setBarWidth(barRef.current?.getBoundingClientRect().width ?? null)
  }, [asking])

  const send = (text = q) => {
    if (!text.trim() || st.status === 'asking') return
    props.onAsk(text.trim())
    setQ('')
    props.onAsking(false)
  }
  const voice = useVoiceInput(setQ, send)

  // ---------- 回答字幕條：思考中、唸回答時顯示；唸完留一下再淡出 ----------
  const live = !!st.qa && (st.status === 'asking' || st.status === 'answering')
  const [sub, setSub] = useState<{ text: string; thinking: boolean } | null>(null)
  const [fading, setFading] = useState(false)
  useEffect(() => {
    if (live && st.qa) {
      setFading(false)
      setSub({ text: st.qa.answer, thinking: st.status === 'asking' })
      return
    }
    if (!sub) return
    const t1 = setTimeout(() => setFading(true), SUB_LINGER_MS)
    const t2 = setTimeout(() => setSub(null), SUB_LINGER_MS + 250)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [live, st.status, st.qa?.answer])
  // 跟著唸到的地方捲動（最多 3 行高）
  useEffect(() => {
    // 自己算 scrollTop（scrollIntoView 會連原網頁一起捲）
    const box = subRef.current
    const el = box?.querySelector('mark')
    if (!box || !el) return
    const top = el.offsetTop - box.offsetTop
    if (top < box.scrollTop || top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top - 4
  }, [st.answerWord?.start])

  const nextRate = () => {
    const i = SPEEDS.findIndex((r) => Math.abs(r - props.rate) < 0.01)
    props.onRate(SPEEDS[(i + 1) % SPEEDS.length])
  }

  const answerText = () => {
    if (!sub) return null
    if (sub.thinking) return <span className="muted">思考中…</span>
    const w = st.status === 'answering' ? st.answerWord : null
    if (!w) return sub.text
    // 目前唸到的這一句淡淡標出來
    return (
      <>
        {sub.text.slice(0, w.start)}
        <mark>{sub.text.slice(w.start, w.end)}</mark>
        {sub.text.slice(w.end)}
      </>
    )
  }

  const grip = (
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
  )
  // 原因提示畫在播放列上方（iframe 只有介面那麼大，浮在按鈕上的提示會被切掉）
  const [hoverPlay, setHoverPlay] = useState(false)
  const playBtn = (small: boolean) => (
    <span className="play-wrap" onMouseEnter={() => setHoverPlay(true)} onMouseLeave={() => setHoverPlay(false)}>
      <button
        className={`play-btn mini-play ${small ? 'tiny' : ''} ${blocked ? 'blocked' : ''}`}
        onClick={props.onToggle}
        aria-label={playing ? '暫停' : blocked ? (props.playHint?.fixLabel ?? props.playHint?.reason) : '播放'}
      >
        {playing ? <IconPause size={small ? 14 : 18} /> : <IconPlay size={small ? 14 : 18} />}
      </button>
    </span>
  )

  return (
    <div className="mini" ref={ref}>
      {sub && (
        <div className={`mini-sub ${fading ? 'out' : ''}`} ref={subRef}>
          {answerText()}
        </div>
      )}
      {blocked && hoverPlay && props.playHint && (
        <div className="mini-tip" role="tooltip">
          {props.playHint.reason}
          {props.playHint.fixLabel && <b>　按 ▶ {props.playHint.fixLabel}</b>}
        </div>
      )}
      {menu && !asking && <CoverageMenu coverage={props.coverage} onCoverage={props.onCoverage} onClose={() => setMenu(false)} />}
      {(props.error || st.error || voice.micNote) && <div className="mini-card error">{props.error ?? st.error ?? voice.micNote}</div>}
      <div className={`mini-bar ${asking ? 'asking' : ''}`} ref={barRef} style={asking && barWidth ? { width: barWidth } : undefined}>
        {grip}
        {asking ? (
          <form
            className="mini-ask"
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                props.onAsking(false)
              }
            }}
          >
            {playBtn(true)}
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={voice.listening ? '請說…' : '問這一段…（Enter 送出、Esc 返回）'}
            />
            <button type="button" className={`icon-btn ${voice.listening ? 'rec' : ''}`} onClick={() => void voice.listen()} title="用講的提問" aria-label="用講的提問">
              🎤
            </button>
            <button className="icon-btn primary-icon" type="submit" disabled={!q.trim() || st.status === 'asking'} aria-label="送出">
              <IconSend size={16} />
            </button>
            <button className="icon-btn" type="button" onClick={() => props.onAsking(false)} title="返回（Esc）" aria-label="返回">
              <IconClose size={16} />
            </button>
          </form>
        ) : (
          <div className="mini-controls">
            <button className="icon-btn" onClick={props.onPrevSentence} disabled={st.status === 'idle'} title="上一句" aria-label="上一句">
              <IconPrev size={16} />
            </button>
            {playBtn(false)}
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
                  <span className="split-btn">
                    <button className="btn primary mini-interpret" onClick={props.onInterpret} title={props.estimateText}>
                      開始解讀
                    </button>
                    <button className="btn primary mini-interpret caret" onClick={() => setMenu((m) => !m)} aria-label="解讀範圍" aria-expanded={menu} title="解讀範圍">
                      ▾
                    </button>
                  </span>
                )
              ))}
            <span className="mini-status" title={props.status}>
              {props.status}
            </span>
            <button className="icon-btn" onClick={openAsk} disabled={props.noAi} title={props.noAi ? '要先設定 AI 才能提問' : '提問（/）'} aria-label="提問">
              <IconAsk size={16} />
            </button>
            <button className="icon-btn" onClick={props.onExpand} title="打開側邊欄（詳細設定、重點、圖片）" aria-label="打開側邊欄">
              ⇤
            </button>
            <button className="icon-btn" onClick={props.onClose} title="關閉 TeachMe" aria-label="關閉">
              <IconClose size={16} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
