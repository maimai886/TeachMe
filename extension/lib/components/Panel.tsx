// 側邊面板的區塊：開始解讀（範圍在小箭頭裡）、全頁重點、圖片解析、正在講（字幕）、提問。
import { useEffect, useRef, useState } from 'react'
import type { CostEstimate, Coverage, ImageNote, LectureItem, PageSummary } from '../shared/types'
import type { PlayerState } from '../engine/player'
import type { Range } from '../shared/sentences'
import { utterancesOf } from '../shared/sentences'
import { toTraditional } from '../shared/chinese'
import { IconClose, IconPlay, IconSend, IconSpark } from './Icons'

export const COVERAGE_LABELS: Record<Coverage, { label: string; hint: string }> = {
  page: { label: '全頁解讀', hint: '開場重點 → 逐段講解，圖片在原位講 → 收尾' },
  selection: { label: '只解讀選取的部分', hint: '先在網頁上反白一段文字' },
  images: { label: '只解析圖片', hint: '依序講每張圖' }
}

const money = (usd: number | null) =>
  usd === null ? '費用依官方價格' : usd === 0 ? '免費' : usd < 0.01 ? '不到 US$0.01' : `約 US$${usd.toFixed(usd < 1 ? 3 : 2)}`

/** 範圍選單：收在「開始解讀」旁邊的小箭頭裡，預設全頁解讀不用選 */
export function CoverageMenu(props: { coverage: Coverage; onCoverage: (c: Coverage) => void; hasSelection?: boolean; onClose: () => void }) {
  return (
    <div className="coverage-menu" role="menu" onKeyDown={(e) => e.key === 'Escape' && props.onClose()}>
      {(Object.keys(COVERAGE_LABELS) as Coverage[]).map((c) => (
        <button
          key={c}
          role="menuitemradio"
          aria-checked={props.coverage === c}
          className={`coverage-item ${props.coverage === c ? 'on' : ''}`}
          onClick={() => {
            props.onCoverage(c)
            props.onClose()
          }}
        >
          <b>{COVERAGE_LABELS[c].label}</b>
          <em>{c === 'selection' && props.hasSelection === false ? '網頁上還沒有反白的文字' : COVERAGE_LABELS[c].hint}</em>
        </button>
      ))}
    </div>
  )
}

/** 開始解讀（AI 只有按這個才會被呼叫）；範圍在旁邊的小箭頭裡 */
export function InterpretCard(props: {
  coverage: Coverage
  onCoverage: (c: Coverage) => void
  /** 這個範圍都解讀過了 */
  done: boolean
  estimate: CostEstimate | null
  running: boolean
  progress: number
  error: string | null
  hasSelection: boolean
  onStart: () => void
  onStop: () => void
}) {
  const [menu, setMenu] = useState(false)
  return (
    <section className="card interpret">
      <div className="card-label">{COVERAGE_LABELS[props.coverage].label}</div>
      {props.running ? (
        <div className="interpret-row">
          <div className="mini-progress">
            <div style={{ width: `${Math.round(props.progress * 100)}%` }} />
          </div>
          <button className="btn" onClick={props.onStop}>
            停止
          </button>
        </div>
      ) : (
        <div className="interpret-row">
          <span className="estimate">
            {props.done
              ? '解讀過了，按 ▶ 從頭播'
              : props.estimate
                ? `${props.estimate.chars.toLocaleString()} 字${props.estimate.images ? `、${props.estimate.images} 張圖` : ''}・${money(props.estimate.usd)}`
                : '計算中…'}
          </span>
          <span className="split-btn">
            <button className="btn primary" disabled={props.done} onClick={props.onStart}>
              開始解讀
            </button>
            <button className="btn primary caret" onClick={() => setMenu((m) => !m)} aria-label="解讀範圍" aria-expanded={menu} title="解讀範圍">
              ▾
            </button>
          </span>
        </div>
      )}
      {menu && <CoverageMenu coverage={props.coverage} onCoverage={props.onCoverage} hasSelection={props.hasSelection} onClose={() => setMenu(false)} />}
      {props.error && (
        <div className="banner error">
          {props.error}
          <button className="link" onClick={props.onStart}>
            重試
          </button>
        </div>
      )}
    </section>
  )
}

export function SummaryCard(props: { summary: PageSummary; onPlay: () => void }) {
  return (
    <section className="card summary">
      <div className="card-head">
        <div className="card-label">全頁重點</div>
        <button className="icon-btn small" onClick={props.onPlay} title="唸出重點" aria-label="唸出重點">
          <IconPlay size={14} />
        </button>
      </div>
      <ol>
        {props.summary.points.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ol>
      {props.summary.conclusion && <p className="conclusion">{props.summary.conclusion}</p>}
    </section>
  )
}

export function ImagesCard(props: { notes: ImageNote[]; onShow: (id: string) => void; onPlay: (n: ImageNote) => void }) {
  return (
    <section className="card images">
      <div className="card-label">圖片</div>
      {props.notes.map((n) => (
        <div key={n.sourceId} className="image-note" onClick={() => props.onShow(n.sourceId)} title="捲到原頁的這張圖">
          <div className="image-head">
            <b>{n.title || '圖片'}</b>
            <button
              className="icon-btn small"
              onClick={(e) => {
                e.stopPropagation()
                props.onPlay(n)
              }}
              aria-label="唸出說明"
            >
              <IconPlay size={14} />
            </button>
          </div>
          <p>{n.explanation}</p>
        </div>
      ))}
    </section>
  )
}

/** 一段文字切成可點的句子；正在唸的句子和字另外標 */
function Sentences(props: {
  text: string
  sentence: Range | null
  word: Range | null
  onPick?: (start: number) => void
  traditional: boolean
}) {
  const shown = props.traditional ? toTraditional(props.text) : props.text
  const parts = utterancesOf(props.text)
  if (!parts.length) return <>{shown}</>
  return (
    <>
      {parts.map((r) => {
        const active = props.sentence && r.start >= props.sentence.start && r.start < props.sentence.end
        const done = props.sentence && r.end <= props.sentence.start
        const w = active && props.word && props.word.start >= r.start && props.word.end <= r.end ? props.word : null
        return (
          <span key={r.start} className={`sent ${active ? 'sentence' : ''} ${done ? 'spoken' : ''}`} onClick={() => props.onPick?.(r.start)}>
            {w ? (
              <>
                <span className="spoken">{shown.slice(r.start, w.start)}</span>
                <span className="word">{shown.slice(w.start, w.end)}</span>
                {shown.slice(w.end, r.end)}
              </>
            ) : (
              shown.slice(r.start, r.end)
            )}
          </span>
        )
      })}
    </>
  )
}

/** 正在講：字幕（點哪一句就從哪一句開始唸）＋補充 */
export function NowCard(props: {
  st: PlayerState
  item: LectureItem | undefined
  waiting: boolean
  traditional: boolean
  onPick: (start: number, part: 'script' | 'extra') => void
}) {
  const { st, item } = props
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('.sentence')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [st.sentence, st.part])
  if (props.waiting) return <section className="card now"><div className="card-label">正在講</div><p className="muted">解讀中，回來之後自動接著播…</p></section>
  if (!item) return null
  return (
    <div ref={ref} className="now-wrap">
      <section className={`card now ${st.part === 'script' ? 'active' : ''}`}>
        <div className="card-label">{item.verbatim ? '原文' : '正在講'}</div>
        <p className="script">
          <Sentences
            text={item.script}
            sentence={st.part === 'script' ? st.sentence : null}
            word={st.part === 'script' ? st.word : null}
            onPick={(s) => props.onPick(s, 'script')}
            traditional={props.traditional}
          />
        </p>
      </section>
      {item.extra && (
        <section className={`card extra-card ${st.part === 'extra' ? 'active' : ''}`}>
          <div className="card-label">
            <IconSpark /> 補充
          </div>
          <p>
            <Sentences
              text={item.extra}
              sentence={st.part === 'extra' ? st.sentence : null}
              word={st.part === 'extra' ? st.word : null}
              onPick={(s) => props.onPick(s, 'extra')}
              traditional={props.traditional}
            />
          </p>
        </section>
      )}
    </div>
  )
}

export function QaCard(props: { st: PlayerState }) {
  const { st } = props
  if (!st.qa || !['asking', 'answering', 'paused'].includes(st.status)) return null
  return (
    <section className="card qa-card">
      <div className="card-label">你的問題</div>
      <p className="q">{st.qa.question}</p>
      <div className="a">{st.status === 'asking' ? <span className="muted">思考中…</span> : st.qa.answer}</div>
    </section>
  )
}

type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start(): void
  stop(): void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}

/** 用講的輸入（webkitSpeechRecognition）。麥克風要先在授權頁允許一次；講完自動交給 onFinal */
export function useVoiceInput(onText: (t: string) => void, onFinal: (t: string) => void) {
  const [listening, setListening] = useState(false)
  const [micNote, setMicNote] = useState<string | null>(null)
  const rec = useRef<Recognition | null>(null)
  const cb = useRef({ onText, onFinal })
  cb.current = { onText, onFinal }
  useEffect(() => () => rec.current?.stop(), [])

  const listen = async () => {
    if (listening) return rec.current?.stop()
    const state = await navigator.permissions.query({ name: 'microphone' as PermissionName }).catch(() => null)
    if (state?.state !== 'granted') {
      setMicNote('要先允許麥克風：已經開了一個授權頁，按「允許」之後回來再按一次麥克風。')
      void chrome.tabs.create({ url: chrome.runtime.getURL('/mic.html') })
      return
    }
    const Ctor = (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition
    if (!Ctor) return setMicNote('這個瀏覽器不支援語音輸入')
    const r = new Ctor()
    r.lang = 'zh-TW'
    r.interimResults = true
    r.continuous = false
    let finalText = ''
    r.onresult = (e) => {
      let interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i]
        if (res.isFinal) finalText += res[0].transcript
        else interim += res[0].transcript
      }
      cb.current.onText(finalText + interim)
    }
    r.onerror = (e) => setMicNote(e.error === 'not-allowed' ? '麥克風沒有權限' : `語音輸入失敗（${e.error}）`)
    r.onend = () => {
      setListening(false)
      if (finalText.trim()) cb.current.onFinal(finalText)
    }
    rec.current = r
    setMicNote(null)
    setListening(true)
    r.start()
  }
  return { listening, micNote, listen }
}

/** 提問框：打字或按麥克風用講的 */
export function AskBox(props: { onSubmit: (q: string) => void; onClose: () => void; busy: boolean }) {
  const [q, setQ] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])

  const submit = (text = q) => {
    if (!text.trim() || props.busy) return
    props.onSubmit(text.trim())
    setQ('')
  }
  const { listening, micNote, listen } = useVoiceInput(setQ, submit)

  return (
    <div className="askbox-wrap">
      <form
        className="askbox"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
      >
        <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} placeholder={listening ? '請說…' : '提出問題…（Esc 關閉）'} />
        <button type="button" className={`icon-btn ${listening ? 'rec' : ''}`} onClick={() => void listen()} aria-label="用講的提問" title="用講的提問">
          🎤
        </button>
        <button className="icon-btn primary-icon" type="submit" disabled={!q.trim() || props.busy} aria-label="送出">
          <IconSend />
        </button>
        <button className="icon-btn" type="button" onClick={props.onClose} aria-label="關閉">
          <IconClose />
        </button>
      </form>
      {micNote && <p className="muted small">{micNote}</p>}
    </div>
  )
}
