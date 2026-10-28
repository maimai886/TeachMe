import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyStatus, LectureItem, WebState } from '@shared/types'
import { LessonPlayer, type PlayerState, type Range } from './engine/player'
import { PdfSource } from './sources/pdfSource'
import { WebSource } from './sources/webSource'
import type { LessonSource } from './sources/types'
import { Settings, loadVoicePrefs } from './components/Settings'
import { Speaker } from './engine/speech'

interface LectureView {
  items: LectureItem[]
  complete: boolean
  generating: boolean
  progress: number
  error: string | null
}

const EMPTY_LECTURE: LectureView = { items: [], complete: false, generating: false, progress: 0, error: null }
const IDLE_STATE: PlayerState = {
  status: 'idle',
  index: 0,
  part: 'script',
  sentence: null,
  word: null,
  qa: null,
  answerWord: null,
  error: null
}
const noopSubscribe = () => () => {}

/** 把一段文字切成：已唸、正在唸的句子（其中正在唸的字另外標）、還沒唸 */
function Highlighted({ text, sentence, word }: { text: string; sentence: Range | null; word: Range | null }) {
  if (!sentence) return <>{text}</>
  const w = word && word.start >= sentence.start && word.end <= sentence.end ? word : null
  return (
    <>
      <span className="spoken">{text.slice(0, sentence.start)}</span>
      <span className="sentence">
        {w ? (
          <>
            <span className="spoken">{text.slice(sentence.start, w.start)}</span>
            <span className="word">{text.slice(w.start, w.end)}</span>
            {text.slice(w.end, sentence.end)}
          </>
        ) : (
          text.slice(sentence.start, sentence.end)
        )}
      </span>
      {text.slice(sentence.end)}
    </>
  )
}

function webPhaseText(s: WebState, count?: number): string {
  if (s.phase === 'loading') return '網頁載入中…'
  if (s.phase === 'extracting') return '正在找正文…'
  if (s.phase === 'error') return s.error ?? '出錯了'
  return `找到 ${count ?? s.segments?.length ?? 0} 段正文`
}

export default function App() {
  const viewerRef = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<LessonSource | null>(null)
  const [player, setPlayer] = useState<LessonPlayer | null>(null)
  const [lecture, setLecture] = useState<LectureView>(EMPTY_LECTURE)
  const [loading, setLoading] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [question, setQuestion] = useState('')
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [mode, setMode] = useState<'pdf' | 'web' | null>(null)
  const [urlInput, setUrlInput] = useState('')
  const [webState, setWebState] = useState<WebState | null>(null)
  const st = useSyncExternalStore(player?.subscribe ?? noopSubscribe, player?.getState ?? (() => IDLE_STATE))

  useEffect(() => {
    void window.teachme.getKeyStatus().then(setKeyStatus)
  }, [])

  // 講稿產生進度
  useEffect(() => {
    if (!source) return
    return window.teachme.onLectureProgress((p) => {
      if (p.docKey !== source.docKey) return
      const generating = !p.lecture.complete && !p.error
      setLecture({
        items: p.lecture.items,
        complete: p.lecture.complete,
        generating,
        progress: p.progress,
        error: p.error ?? null
      })
      player?.setItems(p.lecture.items, generating)
    })
  }, [source, player])

  // 換來源時要拿到最新的 source／player（網頁狀態的監聽只註冊一次）
  const sourceRef = useRef<LessonSource | null>(null)
  const playerRef = useRef<LessonPlayer | null>(null)
  const webNavRef = useRef(-1)

  const resetLesson = useCallback(() => {
    const src = sourceRef.current
    if (src) void window.teachme.cancelGenerate(src.docKey)
    playerRef.current?.dispose()
    src?.dispose()
    sourceRef.current = null
    playerRef.current = null
    setPlayer(null)
    setSource(null)
    setLecture(EMPTY_LECTURE)
  }, [])

  /** 來源準備好之後：建講課引擎、套聲音設定、讀本機快取 */
  const attach = useCallback(async (src: LessonSource) => {
    const p = new LessonPlayer(src)
    await Speaker.whenVoicesReady()
    const prefs = loadVoicePrefs()
    p.speaker.rate = prefs.rate
    p.speaker.voice = prefs.voice
    const cached = await window.teachme.loadLecture(src.docKey, src.fingerprint)
    if (cached) {
      p.setItems(cached.items, false)
      setLecture({ ...EMPTY_LECTURE, items: cached.items, complete: cached.complete, progress: cached.complete ? 1 : 0 })
    }
    sourceRef.current = src
    playerRef.current = p
    setSource(src)
    setPlayer(p)
  }, [])

  const openData = useCallback(
    async (data: Uint8Array, name: string) => {
      if (!viewerRef.current) return
      resetLesson()
      if (mode === 'web') void window.teachme.web.close()
      setMode('pdf')
      setWebState(null)
      setLoading(`正在開啟 ${name}…`)
      try {
        await attach(await PdfSource.open(data, name, viewerRef.current))
      } catch (e) {
        setLecture({ ...EMPTY_LECTURE, error: `開不了這個檔案：${e instanceof Error ? e.message : String(e)}` })
      } finally {
        setLoading(null)
      }
    },
    [mode, resetLesson, attach]
  )

  const openUrl = (e: React.FormEvent) => {
    e.preventDefault()
    if (!urlInput.trim()) return
    resetLesson()
    viewerRef.current?.replaceChildren()
    setMode('web')
    void window.teachme.web.open(urlInput)
  }

  // 網頁狀態：換頁就重來；抽完正文就接上講課引擎
  useEffect(() => {
    return window.teachme.web.onState((s) => {
      setWebState(s)
      if (s.nav !== webNavRef.current) {
        webNavRef.current = s.nav
        resetLesson()
      }
      if (s.phase === 'ready' && s.segments) {
        const nav = s.nav
        void WebSource.create(s).then((src) => {
          if (nav !== webNavRef.current) return // 等雜湊的時候又換頁了
          const old = sourceRef.current
          // 同一頁重抓、段落沒變：保留目前的課
          if (old && old.docKey === src.docKey && old.fingerprint === src.fingerprint) return
          resetLesson()
          void attach(src)
        })
      }
    })
  }, [resetLesson, attach])

  // 網頁畫面是主程序疊上來的原生 view：位置跟著 viewer 區塊，有對話框或錯誤畫面時藏起來
  const wrapRef = useRef<HTMLElement>(null)
  const webVisible = mode === 'web' && !showSettings && !webState?.blocking
  useEffect(() => {
    window.teachme.web.setVisible(webVisible)
    if (!webVisible || !wrapRef.current) return
    const el = wrapRef.current
    const update = () => {
      const r = el.getBoundingClientRect()
      window.teachme.web.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [webVisible])

  const pickFile = async () => {
    const f = await window.teachme.openFile()
    if (f) await openData(f.data, f.name)
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = [...e.dataTransfer.files].find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
    if (file) return openData(new Uint8Array(await file.arrayBuffer()), file.name)
    const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    if (/^https?:\/\//i.test(url.trim())) {
      setUrlInput(url.trim())
      resetLesson()
      viewerRef.current?.replaceChildren()
      setMode('web')
      return void window.teachme.web.open(url.trim())
    }
    setLecture({ ...EMPTY_LECTURE, error: '目前只支援 PDF 和網址' })
  }

  const startLesson = () => {
    if (!source || !player) return
    if (!lecture.complete) {
      setLecture((l) => ({ ...l, generating: true, error: null }))
      player.setItems(lecture.items, true)
      void window.teachme.generateLecture({
        docKey: source.docKey,
        title: source.title,
        segments: source.segments,
        fingerprint: source.fingerprint
      })
    }
    player.start()
  }

  const submitQuestion = (e: React.FormEvent) => {
    e.preventDefault()
    if (!player || !source || !question.trim()) return
    void player.ask(question, source.title)
    setQuestion('')
  }

  // 快捷鍵：空白鍵暫停／繼續，左右鍵上一段／下一段（在輸入框裡打字時不攔）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!player || st.status === 'idle') return
      if ((e.target as HTMLElement).closest('input, textarea, select')) return
      if (e.key === ' ') {
        e.preventDefault()
        player.toggle()
      } else if (e.key === 'ArrowRight') player.next()
      else if (e.key === 'ArrowLeft') player.prev()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [player, st.status])

  const item = lecture.items[st.index] ?? player?.lectureItems[st.index]
  const started = st.status !== 'idle'
  const canAsk = st.status === 'paused' || st.status === 'asking' || st.status === 'answering'
  const statusText: Record<PlayerState['status'], string> = {
    idle: '',
    playing: '上課中',
    paused: '已暫停',
    waiting: '講稿產生中…',
    asking: 'AI 思考中…',
    answering: '回答中',
    finished: '下課了'
  }
  const error = st.error ?? lecture.error

  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="topbar">
        <button onClick={pickFile}>開啟 PDF</button>
        <form className="url" onSubmit={openUrl}>
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="或貼上網址，例如 https://zh.wikipedia.org/wiki/光合作用"
            spellCheck={false}
          />
          <button type="submit" disabled={!urlInput.trim()}>
            開啟網址
          </button>
        </form>
        <div className="title">{source?.title ?? (mode === 'web' ? webState?.title : '') ?? ''}</div>
        {mode === 'web' && webState && (
          <span className={`badge ${webState.phase === 'error' ? 'bad' : ''}`}>
            {webPhaseText(webState, source?.segments.length)}
          </span>
        )}
        {mode === 'web' && (webState?.phase === 'ready' || (webState?.phase === 'error' && !webState.blocking)) && !started && (
          <button onClick={() => void window.teachme.web.reextract()} title="登入或頁面內容變了之後重抓段落">
            重抓
          </button>
        )}
        {source && !started && (
          <button className="primary" onClick={startLesson} disabled={!keyStatus?.hasKey && !lecture.complete}>
            {lecture.complete ? '開始上課' : lecture.items.length ? '繼續產生並上課' : '開始上課'}
          </button>
        )}
        {lecture.generating && (
          <div className="progress" title="講稿產生進度">
            <div style={{ width: `${Math.round(lecture.progress * 100)}%` }} />
            <span>講稿 {Math.round(lecture.progress * 100)}%</span>
          </div>
        )}
        {lecture.complete && !lecture.generating && source && <span className="badge">講稿已存在本機</span>}
        {keyStatus?.source === 'fake' && (
          <span className="mode-chip test" title="TEACHME_FAKE_LLM=1：不呼叫 AI，講稿和回答都是假資料">
            測試模式・假講稿
          </span>
        )}
        {keyStatus && !keyStatus.hasKey && (
          <span className="mode-chip warn" title="到「設定」填 API 金鑰才能產生講稿">
            尚未設定金鑰
          </span>
        )}
        <button onClick={() => setShowSettings(true)} className={keyStatus?.hasKey ? '' : 'warn'}>
          設定{keyStatus?.hasKey ? '' : '（缺金鑰）'}
        </button>
      </header>

      <main className="viewer-wrap" ref={wrapRef}>
        <div className="viewer" ref={viewerRef} />
        {!mode && !loading && (
          <div className="empty">
            <p>把 PDF 拖進來、按「開啟 PDF」，或在上面貼網址</p>
            <p className="hint">之後會支援 PPT、Word</p>
          </div>
        )}
        {mode === 'web' && webState?.blocking && (
          <div className="empty">
            <p className="bad">{webState.error}</p>
            <p className="hint">檢查網址後再按「開啟網址」</p>
          </div>
        )}
        {loading && <div className="empty">{loading}</div>}
        {dragging && <div className="dropzone">放開來開啟</div>}
      </main>

      {source && (
        <footer className="panel">
          {error && <div className="error">{error}</div>}
          <div className="subtitle">
            {item ? (
              <>
                <p className={`script ${st.part === 'script' ? 'active' : ''}`}>
                  <Highlighted
                    text={item.script}
                    sentence={st.part === 'script' ? st.sentence : null}
                    word={st.part === 'script' ? st.word : null}
                  />
                </p>
                {item.extra && (
                  <p className={`extra ${st.part === 'extra' ? 'active' : ''}`}>
                    <b>補充　</b>
                    <Highlighted
                      text={item.extra}
                      sentence={st.part === 'extra' ? st.sentence : null}
                      word={st.part === 'extra' ? st.word : null}
                    />
                  </p>
                )}
              </>
            ) : (
              <p className="muted">
                {started ? statusText[st.status] : `共 ${source.segments.length} 段原文。按「開始上課」。`}
              </p>
            )}
          </div>

          {st.qa && canAsk && (
            <div className="qa">
              <div className="q">問：{st.qa.question}</div>
              <div className="a">
                {st.status === 'asking' ? (
                  '思考中…'
                ) : (
                  <Highlighted
                    text={st.qa.answer}
                    sentence={st.answerWord ? { start: 0, end: st.answerWord.end } : null}
                    word={st.answerWord}
                  />
                )}
              </div>
            </div>
          )}

          <div className="controls">
            <button onClick={() => player?.prev()} disabled={!started} title="上一段（←）">
              ⏮ 上一段
            </button>
            <button className="primary big" onClick={() => player?.toggle()} disabled={!started} title="空白鍵">
              {st.status === 'playing' || st.status === 'waiting' ? '⏸ 暫停' : '▶ 繼續'}
            </button>
            <button onClick={() => player?.next()} disabled={!started} title="下一段（→）">
              下一段 ⏭
            </button>
            <span className="status">
              {statusText[st.status]}
              {lecture.items.length > 0 && started && `　${Math.min(st.index + 1, lecture.items.length)} / ${lecture.items.length}`}
            </span>
            <form className="ask" onSubmit={submitQuestion}>
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onFocus={() => player?.pause()}
                placeholder={started ? '有問題？打字問老師（會先暫停）' : '開始上課後可以提問'}
                disabled={!started || !item}
              />
              <button type="submit" disabled={!question.trim() || !item || (!canAsk && st.status !== 'playing')}>
                提問
              </button>
            </form>
          </div>
        </footer>
      )}

      {showSettings && (
        <Settings
          keyStatus={keyStatus}
          onKeyStatus={setKeyStatus}
          onVoice={(voice, rate) => {
            if (player) {
              player.speaker.voice = voice
              player.speaker.rate = rate
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  )
}
