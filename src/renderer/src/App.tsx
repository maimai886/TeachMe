import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyStatus, LectureItem, LectureStyle, WebState } from '@shared/types'
import { LessonPlayer, type PlayerState } from './engine/player'
import { PdfSource } from './sources/pdfSource'
import { WebSource } from './sources/webSource'
import type { LessonSource } from './sources/types'
import { Settings } from './components/Settings'
import { PlaybackSettings } from './components/PlaybackSettings'
import { loadPrefs, pickVoice, savePrefs, type PlaybackPrefs } from './engine/prefs'
import { Speaker } from './engine/speech'
import { StartScreen } from './components/StartScreen'
import { PlayerBar } from './components/PlayerBar'
import { LessonPanel } from './components/LessonPanel'
import { AskBox } from './components/AskBox'
import { IconFile, IconGlobe, IconPlus, IconRefresh, IconSettings } from './components/Icons'

interface LectureView {
  items: LectureItem[]
  complete: boolean
  generating: boolean
  progress: number
  error: string | null
  notice?: string | null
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

function webPhaseText(s: WebState, count?: number): string {
  if (s.phase === 'loading') return '網頁載入中…'
  if (s.phase === 'extracting') return '正在找正文…'
  if (s.phase === 'error') return s.error ?? '出錯了'
  return `${count ?? s.segments?.length ?? 0} 段`
}

export default function App() {
  const viewerRef = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<LessonSource | null>(null)
  const [player, setPlayer] = useState<LessonPlayer | null>(null)
  const [lecture, setLecture] = useState<LectureView>(EMPTY_LECTURE)
  const [loading, setLoading] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [showStart, setShowStart] = useState(false)
  const [prefs, setPrefs] = useState<PlaybackPrefs>(loadPrefs)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [asking, setAsking] = useState(false)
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
      if (p.docKey !== source.docKey || p.style !== prefsRef.current.style) return
      const generating = !p.lecture.complete && !p.error
      setLecture({
        items: p.lecture.items,
        complete: p.lecture.complete,
        generating,
        progress: p.progress,
        error: p.error ?? null,
        notice: p.notice ?? null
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
  const applyVoice = (p: LessonPlayer, pr: PlaybackPrefs) => {
    p.speaker.voice = pickVoice(pr.voiceURI)
    p.speaker.rate = pr.rate
    p.speaker.volume = pr.volume
  }

  /** 來源準備好之後：建講課引擎、套播放設定、讀本機快取（依目前的語氣） */
  const attach = useCallback(async (src: LessonSource) => {
    const p = new LessonPlayer(src)
    await Speaker.whenVoicesReady()
    applyVoice(p, prefsRef.current)
    const cached = await window.teachme.loadLecture(src.docKey, prefsRef.current.style, src.fingerprint)
    setLecture(
      cached
        ? { ...EMPTY_LECTURE, items: cached.items, complete: cached.complete, progress: cached.complete ? 1 : 0 }
        : EMPTY_LECTURE
    )
    if (cached) p.setItems(cached.items, false)
    sourceRef.current = src
    playerRef.current = p
    setSource(src)
    setPlayer(p)
    return p
  }, [])

  const openData = useCallback(
    async (data: Uint8Array, name: string) => {
      if (!viewerRef.current) return
      setShowStart(false)
      resetLesson()
      if (mode === 'web') void window.teachme.web.close()
      setMode('pdf')
      setWebState(null)
      setLoading(`正在開啟 ${name}…`)
      // 等版面換成「有文件」的樣子，PDF 才量得到閱讀區真正的寬度
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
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

  const openUrl = (url: string) => {
    if (!url.trim()) return
    setShowStart(false)
    setUrlInput(url.trim())
    resetLesson()
    viewerRef.current?.replaceChildren()
    setMode('web')
    void window.teachme.web.open(url.trim())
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
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 820px)').matches
  // 原生的網頁 view 會蓋住 HTML：對話框、入口、錯誤畫面，或窄視窗下的播放設定打開時先藏起來
  const webVisible = mode === 'web' && !showSettings && !showStart && !webState?.blocking && !(popoverOpen && narrow)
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
    if (/^https?:\/\//i.test(url.trim())) return openUrl(url.trim())
    setLecture({ ...EMPTY_LECTURE, error: '目前只支援 PDF 和網址' })
  }

  const startLesson = (p = player, src = source, lec = lecture) => {
    if (!src || !p) return
    if (!lec.complete) {
      setLecture((l) => ({ ...l, generating: true, error: null }))
      p.setItems(lec.items, true)
      // 有圖的頁面先畫成圖片一起送（只有 PDF 需要；網頁的圖由主程序下載）
      void (src.loadImages?.() ?? Promise.resolve(undefined))
        .catch(() => undefined)
        .then((images) =>
          window.teachme.generateLecture({
            docKey: src.docKey,
            title: src.title,
            segments: src.segments,
            fingerprint: src.fingerprint,
            style: prefsRef.current.style,
            images
          })
        )
    }
    p.start()
  }

  /** 速度、聲音、音量：存起來，正在唸的這句用新設定重唸 */
  const changePrefs = (next: PlaybackPrefs) => {
    setPrefs(next)
    prefsRef.current = next
    savePrefs(next)
    if (player) {
      applyVoice(player, next)
      player.applyVoiceChange()
    }
  }

  /**
   * 換語氣或換 AI 來源／模型：講稿是另一份。讀本機的那份（有的話留在同一段）；
   * 上課中就直接用新設定接著上（沒有就重新產生）
   */
  const reloadLecture = async (style: LectureStyle) => {
    const src = sourceRef.current
    if (!src) return
    const wasStarted = st.status !== 'idle'
    const at = lecture.items[st.index]?.sourceId
    void window.teachme.cancelGenerate(src.docKey)
    playerRef.current?.dispose()
    const p = new LessonPlayer(src)
    applyVoice(p, prefsRef.current)
    const cached = await window.teachme.loadLecture(src.docKey, style, src.fingerprint)
    const lec = cached
      ? { ...EMPTY_LECTURE, items: cached.items, complete: cached.complete, progress: cached.complete ? 1 : 0 }
      : EMPTY_LECTURE
    if (cached) {
      p.setItems(cached.items, false)
      if (at) p.jumpTo(at)
    }
    setLecture(lec)
    playerRef.current = p
    setPlayer(p)
    const ks = await window.teachme.getKeyStatus()
    if (wasStarted && (ks.hasKey || lec.complete)) startLesson(p, src, lec)
  }

  const changeStyle = async (style: LectureStyle) => {
    if (style === prefs.style) return
    const next = { ...prefs, style }
    setPrefs(next)
    prefsRef.current = next
    savePrefs(next)
    await reloadLecture(style)
  }

  /** 關掉設定時：講稿用的 AI 換了就換一份講稿 */
  const scriptAiRef = useRef('')
  const closeSettings = async () => {
    setShowSettings(false)
    const v = await window.teachme.llm.get()
    const now = `${v.script.provider}:${v.script.model}`
    if (scriptAiRef.current && now !== scriptAiRef.current) await reloadLecture(prefsRef.current.style)
    scriptAiRef.current = now
  }
  useEffect(() => {
    void window.teachme.llm.get().then((v) => (scriptAiRef.current = `${v.script.provider}:${v.script.model}`))
  }, [])

  const item = lecture.items[st.index] ?? player?.lectureItems[st.index]
  const started = st.status !== 'idle'
  const error = st.error ?? lecture.error
  const canStart = !!source && (!!keyStatus?.hasKey || lecture.complete)

  const togglePlay = () => {
    if (!player) return
    if (st.status === 'idle') startLesson()
    else player.toggle()
  }
  const openAsk = () => {
    if (!player || !started) return
    player.pause()
    setAsking(true)
  }
  const submitQuestion = (q: string) => {
    if (!player || !source) return
    void player.ask(q, source.title)
    setAsking(false)
  }

  // 快捷鍵：空白鍵暫停／繼續，左右鍵上一段／下一段，/ 提問（在輸入框裡打字時不攔）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!player || showStart || showSettings) return
      if ((e.target as HTMLElement).closest('input, textarea, select')) return
      if (e.key === ' ') {
        e.preventDefault()
        if (st.status === 'idle') {
          if (canStart) startLesson()
        } else player.toggle()
      } else if (st.status === 'idle') return
      else if (e.key === 'ArrowRight') player.next()
      else if (e.key === 'ArrowLeft') player.prev()
      else if (e.key === '/') {
        e.preventDefault()
        openAsk()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const docTitle = source?.title ?? (mode === 'web' ? webState?.title || webState?.url : '') ?? ''
  const startError = !mode ? lecture.error : null
  const webHint =
    mode === 'web' && webState && webState.phase !== 'ready' && !webState.blocking ? webPhaseText(webState) : null

  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.relatedTarget) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="header">
        <div className="brand">
          <span className="logo">T</span>
          <span className="brand-name">TeachMe</span>
        </div>
        {mode && (
          <div className="doc-pill" title={mode === 'web' ? webState?.url : docTitle}>
            {mode === 'web' ? <IconGlobe size={16} /> : <IconFile size={16} />}
            <span className="doc-title">{docTitle || '開啟中…'}</span>
            {mode === 'web' && webState && (
              <span className={`phase ${webState.phase}`}>{webPhaseText(webState, source?.segments.length)}</span>
            )}
            {mode === 'web' && (webState?.phase === 'ready' || (webState?.phase === 'error' && !webState.blocking)) && !started && (
              <button className="icon-btn small" onClick={() => void window.teachme.web.reextract()} title="登入或頁面變了之後重抓內容" aria-label="重抓">
                <IconRefresh />
              </button>
            )}
          </div>
        )}
        <div className="header-spacer" />
        {keyStatus?.source === 'fake' && (
          <span className="mode-chip test" title="TEACHME_FAKE_LLM=1：不呼叫 AI，講稿和回答都是假資料">測試模式</span>
        )}
        {keyStatus && !keyStatus.hasKey && (
          <button className="mode-chip warn as-btn" onClick={() => setShowSettings(true)} title="到設定填 API 金鑰">
            尚未設定金鑰
          </button>
        )}
        {lecture.complete && source && <span className="saved" title="這份講稿存在本機，下次打開不用重新產生">已存本機</span>}
        {mode && (
          <button className="btn ghost" onClick={() => setShowStart(true)}>
            <IconPlus /> <span className="hide-narrow">新文件</span>
          </button>
        )}
        <button className="icon-btn" onClick={() => setShowSettings(true)} aria-label="設定" title="設定">
          <IconSettings />
        </button>
      </header>

      <div className={`body ${mode ? 'has-doc' : ''}`}>
        <main className="reader" ref={wrapRef}>
          <div className="viewer" ref={viewerRef} />
          {loading && <div className="reader-msg"><div className="spinner" />{loading}</div>}
          {mode === 'web' && webState?.blocking && (
            <div className="reader-msg">
              <p className="bad">{webState.error}</p>
              <button className="btn" onClick={() => setShowStart(true)}>換一個網址</button>
            </div>
          )}
        </main>
        {mode && (
          <div className="side">
            {asking && <AskBox onSubmit={submitQuestion} onClose={() => setAsking(false)} busy={st.status === 'asking'} />}
            <LessonPanel st={st} item={item} segmentCount={source?.segments.length ?? 0} error={error} notice={lecture.notice ?? null} hint={webHint} />
          </div>
        )}
        {!mode && (
          <StartScreen
            keyStatus={keyStatus}
            error={startError}
            onPickFile={pickFile}
            onOpenUrl={openUrl}
            onOpenSettings={() => setShowSettings(true)}
          />
        )}
      </div>

      {mode && (
        <PlayerBar
          status={st.status}
          index={st.index}
          total={lecture.items.length}
          segmentCount={source?.segments.length ?? 0}
          generating={lecture.generating ? lecture.progress : null}
          canStart={canStart}
          onToggle={togglePlay}
          onPrev={() => player?.prev()}
          onNext={() => player?.next()}
          onSeek={(i) => player?.seek(i)}
          onAsk={openAsk}
        >
          <PlaybackSettings prefs={prefs} onChange={changePrefs} onStyle={(s) => void changeStyle(s)} onOpenChange={setPopoverOpen} />
        </PlayerBar>
      )}

      {showStart && mode && (
        <StartScreen
          keyStatus={keyStatus}
          error={null}
          onPickFile={pickFile}
          onOpenUrl={openUrl}
          onOpenSettings={() => setShowSettings(true)}
          onClose={() => setShowStart(false)}
        />
      )}
      {dragging && <div className="drop-overlay">放開來開啟</div>}
      {showSettings && (
        <Settings
          keyStatus={keyStatus}
          onKeyStatus={setKeyStatus}
          onClose={() => void closeSettings()}
        />
      )}
    </div>
  )
}
