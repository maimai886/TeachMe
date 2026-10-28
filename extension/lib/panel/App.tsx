// TeachMe 控制台（Side Panel）：跟著目前的分頁，抽正文、選解讀範圍、開始解讀（只有按下去才呼叫 AI）、
// 播放、字幕、分析結果、提問、設定都在這裡。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { COVERAGE_SCOPES, type CostEstimate, type Coverage, type ImageNote, type Interpretation, type InterpretProgress, type InterpretRequest, type KeyStatus, type LectureItem, type PageContent, type Scope, type Segment } from '../shared/types'
import { lessonPlaylist } from '../shared/playlist'
import { pageKey } from '../shared/url'
import { api } from '../api'
import { isViewerUrl, toPage, type ExtractResult, type FromPage, type HighlightCmd, type HostAction } from '../messages'
import { LessonPlayer, type PlayerState } from '../engine/player'
import { originalItems } from '../engine/original'
import { DEFAULT_PREFS, lessonOptions, loadPrefs, savePrefs, type PlaybackPrefs } from '../engine/prefs'
import { pickVoice, Speaker } from '../engine/speech'
import { PlayerBar } from '../components/PlayerBar'
import { ModeSwitch, PlaybackSettings } from '../components/PlaybackSettings'
import { AskBox, COVERAGE_LABELS, ImagesCard, InterpretCard, NowCard, QaCard, SummaryCard } from '../components/Panel'
import { Settings } from '../components/Settings'
import { MiniBar } from '../components/MiniBar'
import { IconClose, IconRefresh, IconSettings } from '../components/Icons'

const WEB_SEGMENTER_VERSION = 5
const IDLE: PlayerState = { status: 'idle', index: 0, part: 'script', sentence: null, word: null, qa: null, answerWord: null, error: null }
const noop = () => () => {}

function hash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** 測試時可以用 sidepanel.html?tabId=123 指定要控制的分頁 */
const fixedTab = Number(new URLSearchParams(location.search).get('tabId')) || null

export default function App() {
  const [tab, setTab] = useState<{ id: number; url?: string } | null>(null)
  const [page, setPage] = useState<PageContent | null>(null)
  const [pageState, setPageState] = useState<'loading' | 'ready' | 'unsupported' | 'error' | 'pdf'>('loading')
  const [pageError, setPageError] = useState<string | null>(null)
  const [prefs, setPrefs] = useState<PlaybackPrefs>(DEFAULT_PREFS)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null)
  const [fake, setFake] = useState(false)
  const [result, setResult] = useState<Interpretation>({})
  const [complete, setComplete] = useState<Scope[]>([])
  const [estimate, setEstimate] = useState<CostEstimate | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  /** 頁面上的容器現在是小播放列還是側邊欄（同一個 iframe，播放不會中斷） */
  const [layout, setLayout] = useState<'mini' | 'sidebar'>('mini')
  const [push, setPush] = useState(true)
  const [asking, setAsking] = useState(false)
  const [player, setPlayer] = useState<LessonPlayer | null>(null)
  const playerRef = useRef<LessonPlayer | null>(null)
  const portRef = useRef<chrome.runtime.Port | null>(null)
  const tabRef = useRef(tab)
  tabRef.current = tab
  const st = useSyncExternalStore(player?.subscribe ?? noop, player?.getState ?? (() => IDLE))

  const noAi = !!keyStatus && !keyStatus.hasKey
  const mode = noAi ? 'original' : prefs.mode

  // ---------- 初始化：設定、金鑰、目前的分頁 ----------
  useEffect(() => {
    void loadPrefs().then(setPrefs)
    void chrome.storage.local.get('teachme.host').then((v) => {
      const h = v['teachme.host'] as { layout?: 'mini' | 'sidebar'; push?: boolean } | undefined
      if (h?.layout) setLayout(h.layout)
      if (h?.push !== undefined) setPush(h.push)
    })
    void api.getKeyStatus().then(setKeyStatus)
    void api.isFake().then(setFake)
    const pick = async () => {
      if (fixedTab) {
        const t = await chrome.tabs.get(fixedTab)
        return setTab({ id: fixedTab, url: t.url })
      }
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (t?.id) setTab({ id: t.id, url: t.url })
    }
    void pick()
    // 控制中的分頁換了網址（例如 PDF 改用 TeachMe 開啟）；沒有指定分頁時，也跟著切換到使用者正在看的分頁
    const onActivated = (info: { tabId: number }) => void chrome.tabs.get(info.tabId).then((t) => setTab({ id: info.tabId, url: t.url }))
    const onUpdated = (id: number, info: { status?: string }, t: chrome.tabs.Tab) => {
      // 檢視頁開好檔案時自己會通知（page-changed），這裡不重複載入
      if (id === tabRef.current?.id && info.status === 'complete' && !isViewerUrl(t.url)) setTab({ id, url: t.url })
    }
    // 離開 Chrome 內建的 PDF 檢視器時，Chrome 會換掉整個分頁（分頁 id 會變）
    const onReplaced = (added: number, removed: number) => {
      if (removed !== tabRef.current?.id) return
      void chrome.tabs.get(added).then((t) => {
        tabRef.current = { id: added, url: t.url }
        setTab({ id: added, url: t.url })
      })
    }
    if (!fixedTab) chrome.tabs.onActivated.addListener(onActivated)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.tabs.onReplaced.addListener(onReplaced)
    return () => {
      chrome.tabs.onReplaced.removeListener(onReplaced)
      chrome.tabs.onActivated.removeListener(onActivated)
      chrome.tabs.onUpdated.removeListener(onUpdated)
    }
  }, [])

  // ---------- 抽正文（不花錢）、讀已經解讀過的部分 ----------
  const stopInterpret = () => {
    portRef.current?.disconnect()
    portRef.current = null
    setRunning(false)
  }

  const loadPage = useCallback(async (t: { id: number; url?: string }) => {
    stopInterpret()
    playerRef.current?.dispose()
    playerRef.current = null
    setPlayer(null)
    setPage(null)
    setResult({})
    setComplete([])
    setError(null)
    setNotice(null)
    setPageError(null)
    if (!t.url || (!/^(https?|file):/.test(t.url) && !isViewerUrl(t.url))) return setPageState('unsupported')
    // Chrome 內建的 PDF 檢視器裡讀不到文字：請使用者用 TeachMe 開啟
    if (/\.pdf(\?|#|$)/i.test(t.url) && !isViewerUrl(t.url)) return setPageState('pdf')
    setPageState('loading')
    const r = await toPage<ExtractResult>(t.id, t.url, { tm: 'extract' })
    if (!r) {
      setPageState('error')
      return setPageError('讀不到這個頁面。重新整理頁面後再試一次（剛裝好擴充時，已經開著的分頁要重新整理）。')
    }
    if (!r.segments.length) {
      setPageState('error')
      return setPageError(r.error ? `抽正文失敗：${r.error}` : '這個頁面找不到可以唸的文字（可能要先登入）。')
    }
    const p: PageContent = {
      docKey: r.docKey ?? `web-${hash(pageKey(r.url))}-s${WEB_SEGMENTER_VERSION}`,
      url: r.url,
      title: r.title,
      segments: r.segments
    }
    setPage(p)
    setPageState('ready')
  }, [])

  useEffect(() => {
    if (tab) void loadPage(tab)
  }, [tab?.id, tab?.url, loadPage])

  // 頁面送來的訊息：網址變了、點了原文、按了暫停鍵
  useEffect(() => {
    const onMsg = (msg: FromPage, sender: chrome.runtime.MessageSender) => {
      if (!msg || !('tm' in msg) || sender.tab?.id !== tabRef.current?.id) return
      if (msg.tm === 'page-changed') {
        const t = { id: tabRef.current!.id, url: msg.url }
        tabRef.current = t
        setTab(t)
      }
      else if (msg.tm === 'jump') playerRef.current?.jumpTo(msg.segId, msg.offset)
      else if (msg.tm === 'toggle') playerRef.current?.toggle()
      else if (msg.tm === 'ask') setAsking(true)
      else if (msg.tm === 'layout' && msg.layout !== 'hidden') setLayout(msg.layout)
    }
    chrome.runtime.onMessage.addListener(onMsg)
    return () => chrome.runtime.onMessage.removeListener(onMsg)
  }, [loadPage])

  // ---------- 播放清單 ----------
  const request = (scopes: Scope[], selectedIds?: string[]): InterpretRequest | null =>
    page && { docKey: page.docKey, title: page.title, segments: page.segments, scopes, options: lessonOptions(prefsRef.current), selectedIds }

  /** 解讀結果 → 從頭播到尾的清單（全頁解讀：開場 → 逐段，圖在原位 → 收尾）。bodyDone：逐段都回來了，才放收尾 */
  function playlistFor(r: Interpretation, m: typeof mode, bodyDone: boolean): LectureItem[] {
    if (!page) return []
    if (m === 'original') return originalItems(page.segments)
    return lessonPlaylist(r, page.segments, prefsRef.current.coverage, bodyDone)
  }

  // 頁面、講法、風格變了：重建播放引擎，讀已經解讀過的部分（不呼叫 AI）
  useEffect(() => {
    if (!page || !tab) return
    let cancelled = false
    const segs = new Map(page.segments.map((s) => [s.id, s]))
    const order = new Map(page.segments.map((s, i) => [s.id, i]))
    const p = new LessonPlayer({
      title: page.title,
      segments: segs,
      order,
      highlight: (cmd: HighlightCmd) => void toPage(tab.id, tab.url, { tm: 'highlight', cmd }),
      bubble: (segId, text) => void toPage(tab.id, tab.url, { tm: 'bubble', segId, text })
    })
    p.prefs = prefsRef.current
    void (async () => {
      const voices = await Speaker.voices()
      p.voices = { tw: pickVoice(voices, prefsRef.current.voiceTW, false), cn: pickVoice(voices, prefsRef.current.voiceCN, true) }
      const req = request(COVERAGE_SCOPES[prefsRef.current.coverage])
      const loaded = req ? ((await chrome.runtime.sendMessage({ bg: 'load', req })) as { result: Interpretation; complete: Scope[] }) : null
      if (cancelled) return
      const r = loaded?.result ?? {}
      setResult(r)
      setComplete(loaded?.complete ?? [])
      p.setItems(playlistFor(r, mode, (loaded?.complete ?? []).includes('paragraphs')), false)
      playerRef.current?.dispose()
      playerRef.current = p
      ;(window as unknown as { __tmPlayer: LessonPlayer }).__tmPlayer = p // 除錯用
      setPlayer(p)
    })()
    return () => {
      cancelled = true
    }
  }, [page, mode, prefs.coverage, prefs.style, prefs.detail, prefs.customStyle])

  useEffect(() => {
    if (player) {
      player.prefs = prefs
    }
  }, [prefs, player])

  // 頁面上的點擊和暫停鍵只在播放中／暫停時有作用
  useEffect(() => {
    if (!tab) return
    void toPage(tab.id, tab.url, { tm: 'state', active: st.status !== 'idle', toggleKey: prefs.toggleKey })
  }, [st.status !== 'idle', prefs.toggleKey, tab])

  // ---------- 頁面上的容器 ----------
  const hostCall = (action: HostAction) => tab && void toPage(tab.id, tab.url, { tm: 'host', action })
  // 換分頁資訊時才換一個新的函式（小播放列收到新的就會重報大小）
  const miniSize = useCallback(
    (width: number, height: number) => tab && void toPage(tab.id, tab.url, { tm: 'host', action: { type: 'miniSize', width, height } }),
    [tab?.id, tab?.url]
  )
  useEffect(() => {
    document.documentElement.classList.toggle('mini-layout', layout === 'mini')
  }, [layout])

  // ---------- 費用估算（不呼叫 AI） ----------
  useEffect(() => {
    if (!page || mode !== 'explain') return setEstimate(null)
    const req = request(COVERAGE_SCOPES[prefs.coverage])
    if (!req) return
    let cancelled = false
    void chrome.runtime.sendMessage({ bg: 'estimate', req }).then((e: CostEstimate) => !cancelled && setEstimate(e))
    return () => {
      cancelled = true
    }
  }, [page, mode, prefs.coverage, prefs.style, prefs.detail, prefs.customStyle, keyStatus, running])

  // ---------- 開始解讀（唯一會呼叫 AI 的地方） ----------
  const startInterpret = async (): Promise<boolean> => {
    if (!page || !tab) return false
    const scopes = COVERAGE_SCOPES[prefs.coverage]
    setError(null)
    setNotice(null)
    let selectedIds: string[] | undefined
    if (scopes.includes('selection')) {
      selectedIds = (await toPage<string[]>(tab.id, tab.url, { tm: 'selection' })) ?? []
      if (!selectedIds.length) {
        setError('「只解讀選取的部分」要先在網頁上反白一段文字')
        return false
      }
    }
    const req = request(scopes, selectedIds)!
    if (scopes.includes('images') && isViewerUrl(tab.url)) req.images = (await toPage<Record<string, string>>(tab.id, tab.url, { tm: 'images' })) ?? undefined
    const port = chrome.runtime.connect({ name: 'interpret' })
    portRef.current = port
    setRunning(true)
    setProgress(0)
    port.onMessage.addListener((m: InterpretProgress | { finished: true }) => {
      if ('finished' in m) {
        setRunning(false)
        portRef.current = null
        port.disconnect()
        playerRef.current?.setItems(playlistFor(resultRef.current, mode, true), false)
        return
      }
      setResult(m.result)
      setProgress(m.progress)
      if (m.error) setError(m.error)
      if (m.notice) setNotice(m.notice)
      if (m.done) setComplete((c) => (c.includes(m.scope) ? c : [...c, m.scope]))
      resultRef.current = m.result
      const allDone = m.done && m.scope === scopes[scopes.length - 1]
      playerRef.current?.setItems(playlistFor(m.result, mode, allDone || (m.scope === 'paragraphs' && m.done)), !allDone)
    })
    port.onDisconnect.addListener(() => {
      setRunning(false)
      playerRef.current?.setItems(playlistFor(resultRef.current, mode, false), false)
    })
    port.postMessage(req)
    return true
  }
  const resultRef = useRef(result)
  resultRef.current = result

  // ---------- 設定 ----------
  const changePrefs = (next: PlaybackPrefs) => {
    setPrefs(next)
    prefsRef.current = next
    savePrefs(next)
    if (player) {
      player.prefs = next
      void Speaker.voices().then((voices) => {
        player.voices = { tw: pickVoice(voices, next.voiceTW, false), cn: pickVoice(voices, next.voiceCN, true) }
        player.applyVoiceChange()
      })
    }
  }

  /** 真的不能播的時候：原因和一個可以點的修正動作（▶ 不會沒理由地變灰） */
  const playBlocker = (): { reason: string; fix?: { label: string; run: () => void | Promise<unknown>; thenPlay?: boolean } } | null => {
    if (pageState === 'loading') return { reason: '還在讀這一頁…' }
    if (pageState === 'pdf') return { reason: '這是 PDF，要先用 TeachMe 開啟', fix: tab ? { label: '用 TeachMe 開啟', run: () => void chrome.runtime.sendMessage({ bg: 'openViewer', src: tab.url, tabId: tab.id }) } : undefined }
    if (pageState !== 'ready') return { reason: pageError ?? '這一頁讀不到可以唸的文字', fix: tab ? { label: '重新讀取', run: () => void loadPage(tab) } : undefined }
    if ((player?.lectureItems.length ?? 0) > 0 || running) return null
    if (mode === 'explain') {
      const cost = money(estimate)
      // 舊版只做了重點（沒有開場講稿）的頁面，載入時當成沒解讀過；按 ▶ 就補做全頁講解
      return {
        reason: `${result.summary && !result.summary.intro?.length ? '這頁之前只做了重點，還沒有可以播的講解' : '還沒解讀這一頁'}${cost ? `（${cost}）` : ''}`,
        fix: { label: result.summary ? '補做全頁講解' : '開始解讀', run: () => startInterpret(), thenPlay: true }
      }
    }
    return { reason: '這一頁找不到可以唸的段落' }
  }

  const togglePlay = async () => {
    if (!player) return
    const block = playBlocker()
    if (block && st.status === 'idle') {
      if (!block.fix) return
      const started = await block.fix.run()
      // 按 ▶ 開始解讀：等第一段回來就自動開始唸
      if (block.fix.thenPlay && started) player.setItems(player.lectureItems, true)
      else return
    }
    if (st.status === 'idle') {
      if (!player.voices.tw && !player.voices.cn) {
        const voices = await Speaker.voices()
        player.voices = { tw: pickVoice(voices, prefs.voiceTW, false), cn: pickVoice(voices, prefs.voiceCN, true) }
      }
      await player.speaker.calibrate(player.voices.tw)
      if (player.voices.cn) await player.speaker.calibrate(player.voices.cn)
    }
    player.toggle()
  }

  // 面板裡的空白鍵（不在輸入框時）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!player || showSettings) return
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      if (e.key === prefs.toggleKey) {
        e.preventDefault()
        void togglePlay()
      } else if (e.key === '/') {
        e.preventDefault()
        setAsking(true)
      } else if (st.status === 'idle') return
      else if (e.key === 'ArrowRight') player.next()
      else if (e.key === 'ArrowLeft') player.prev()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const showFigure = (id: string) => tab && void toPage(tab.id, tab.url, { tm: 'highlight', cmd: { segId: id, scroll: true } })
  const playNote = (n: ImageNote) => {
    showFigure(n.sourceId)
    player?.playOnce({ sourceId: n.sourceId, script: n.explanation, extra: '' })
  }
  /** 重點清單旁的 ▶：從開場開始播 */
  const playFromStart = () => {
    if (!player?.lectureItems.length) return
    player.seek(0)
    if (player.state.status === 'idle' || player.state.status === 'paused' || player.state.status === 'finished') void togglePlay()
  }

  const items = player?.lectureItems ?? []
  const item = items[st.index]
  const pageStatus = running
    ? '解讀中…'
    : mode === 'original'
      ? '原文朗讀（不用 AI）'
      : COVERAGE_SCOPES[prefs.coverage].every((sc) => complete.includes(sc))
        ? `已解讀（${COVERAGE_LABELS[prefs.coverage].label}）`
        : complete.length || items.length
          ? '解讀到一半，按「開始解讀」接著做'
          : '新頁面，尚未解讀'
  const blocker = playBlocker()
  const playHint = blocker && { reason: blocker.reason, fixLabel: blocker.fix?.label }
  const needInterpret = mode === 'explain' && !COVERAGE_SCOPES[prefs.coverage].every((sc) => complete.includes(sc))
  function money(e: CostEstimate | null) {
    return !e ? '' : `${e.chars.toLocaleString()} 字${e.images ? `、${e.images} 張圖` : ''}・${e.usd === null ? '費用依官方價格' : e.usd === 0 ? '免費' : `約 US$${e.usd.toFixed(3)}`}`
  }

  // 小播放列（預設）：原網頁是主角，介面只留基本操作
  if (layout === 'mini') {
    const miniStatus =
      pageState === 'loading'
        ? '讀取中…'
        : pageState === 'pdf'
          ? 'PDF：打開側邊欄用 TeachMe 開啟'
          : pageState !== 'ready'
            ? (pageError ?? '這頁不能用')
            : st.status === 'waiting'
              ? '解讀中，回來就接著播'
              : st.status !== 'idle' && items.length
                ? `${Math.min(st.index + 1, items.length)}/${items.length}`
                : noAi
                  ? '未設定 AI・可以朗讀原文'
                  : items.length
                    ? `${items.length} 段`
                    : pageStatus
    return (
      <MiniBar
        st={st}
        playHint={playHint}
        asking={asking}
        onAsking={setAsking}
        mode={mode}
        noAi={noAi}
        rate={prefs.rate}
        needInterpret={needInterpret}
        coverage={prefs.coverage}
        onCoverage={(c) => changePrefs({ ...prefs, coverage: c })}
        running={running}
        progress={progress}
        estimateText={money(estimate)}
        status={miniStatus}
        error={error}
        onToggle={() => void togglePlay()}
        onPrevSentence={() => player?.prevSentence()}
        onNextSentence={() => player?.nextSentence()}
        onMode={(m) => changePrefs({ ...prefs, mode: m })}
        onRate={(r) => changePrefs({ ...prefs, rate: r })}
        onInterpret={() => void startInterpret()}
        onStop={stopInterpret}
        onAsk={(q) => void player?.ask(q, { style: prefs.style, customStyle: prefs.customStyle })}
        onExpand={() => {
          setLayout('sidebar')
          hostCall({ type: 'layout', layout: 'sidebar' })
        }}
        onClose={() => hostCall({ type: 'hide' })}
        onDragStart={(x, y) => hostCall({ type: 'drag', kind: 'move', x, y })}
        onSize={miniSize}
      />
    )
  }

  return (
    <div className="panel-app">
      <header className="p-header">
        <div className="p-title" title={page?.url}>
          <b>{page?.title || 'TeachMe'}</b>
          <span className="muted small">{page ? pageStatus : ''}</span>
        </div>
        {fake && <span className="mode-chip test">測試模式</span>}
        {page && (
          <button className="icon-btn small" onClick={() => tab && void loadPage(tab)} title="重新抓這頁的內容（不花錢）" aria-label="重新抓">
            <IconRefresh />
          </button>
        )}
        <button className="icon-btn" onClick={() => setShowSettings(true)} title="AI 設定" aria-label="AI 設定">
          <IconSettings />
        </button>
        <button
          className="btn ghost small-btn"
          onClick={() => {
            setPush(!push)
            hostCall({ type: 'push', push: !push })
          }}
          title={push ? '改成浮在頁面上' : '改成推開原頁'}
        >
          {push ? '推開' : '浮動'}
        </button>
        <button
          className="icon-btn small"
          onClick={() => {
            setLayout('mini')
            hostCall({ type: 'layout', layout: 'mini' })
          }}
          title="收合成小播放列"
          aria-label="收合"
        >
          ⇥
        </button>
        <button className="icon-btn small" onClick={() => hostCall({ type: 'hide' })} title="關閉 TeachMe" aria-label="關閉">
          <IconClose size={16} />
        </button>
      </header>
      {page && (
        <PlayerBar
          status={st.status}
          index={st.index}
          total={items.length}
          segmentCount={page.segments.length}
          generating={running ? progress : null}
          hint={playHint}
          onToggle={() => void togglePlay()}
          onPrev={() => player?.prev()}
          onNext={() => player?.next()}
          onSeek={(i) => player?.seek(i)}
          onAsk={() => {
            player?.pause()
            setAsking(true)
          }}
        >
          <PlaybackSettings prefs={prefs} noAi={noAi} onChange={changePrefs} />
        </PlayerBar>
      )}

      <main className="p-body">
        {pageState === 'unsupported' && (
          <div className="empty-state">
            <p>這個頁面不能用（瀏覽器內建頁面）。打開一般網頁，或開啟本機的 PDF／Word 檔。</p>
            <button className="btn primary" onClick={() => void chrome.runtime.sendMessage({ bg: 'openViewer' })}>
              開啟本機檔案
            </button>
          </div>
        )}
        {pageState === 'pdf' && tab && (
          <div className="empty-state">
            <p>這是 PDF。用 TeachMe 開啟後，就能照原版面朗讀、高亮和解讀。</p>
            <button className="btn primary" onClick={() => void chrome.runtime.sendMessage({ bg: 'openViewer', src: tab.url, tabId: tab.id })}>
              用 TeachMe 開啟
            </button>
          </div>
        )}
        {pageState === 'loading' && <div className="empty-state"><div className="spinner" /> 正在讀這一頁…</div>}
        {pageState === 'error' && <div className="banner error">{pageError}</div>}
        {page && (
          <>
            {noAi && (
              <div className="banner warn ai-banner">
                <span>未設定 AI，目前逐字朗讀原文</span>
                <button className="btn primary small-btn" onClick={() => setShowSettings(true)}>
                  設定 AI
                </button>
              </div>
            )}
            <div className="mode-row">
              <ModeSwitch mode={mode} noAi={noAi} onChange={(m) => changePrefs({ ...prefs, mode: m })} />
            </div>
            {mode === 'explain' && (
              <InterpretCard
                coverage={prefs.coverage}
                onCoverage={(c) => changePrefs({ ...prefs, coverage: c })}
                done={!needInterpret}
                estimate={estimate}
                running={running}
                progress={progress}
                error={error}
                hasSelection
                onStart={() => void startInterpret()}
                onStop={stopInterpret}
              />
            )}
            {notice && <div className="banner notice">{notice}</div>}
            {st.error && <div className="banner error">{st.error}</div>}
            {asking && (
              <AskBox
                busy={st.status === 'asking'}
                onClose={() => setAsking(false)}
                onSubmit={(q) => {
                  void player?.ask(q, { style: prefs.style, customStyle: prefs.customStyle })
                  setAsking(false)
                }}
              />
            )}
            <QaCard st={st} />
            {st.status !== 'idle' && prefs.showSubtitles && (
              <NowCard
                st={st}
                item={item}
                waiting={st.status === 'waiting'}
                traditional={prefs.subtitleTraditional}
                onPick={(s, part) => player?.jumpToSentence(s, part)}
              />
            )}
            {mode === 'explain' && result.summary && <SummaryCard summary={result.summary} onPlay={playFromStart} />}
            {mode === 'explain' && result.images && result.images.length > 0 && (
              <ImagesCard notes={result.images} onShow={showFigure} onPlay={playNote} />
            )}
            {st.status === 'idle' && (
              <section className="card empty-card">
                <div className="card-label">怎麼用</div>
                <p>
                  {mode === 'original'
                    ? `找到 ${items.length} 段。按上方 ▶ 開始逐字朗讀。`
                    : items.length
                      ? `${items.length} 段解說準備好了，按上方 ▶ 開始。`
                      : '按「開始解讀」（或直接按 ▶），第一批回來就從開場開始播。'}
                </p>
                <ul className="tips">
                  <li><kbd>{prefs.toggleKey === ' ' ? '空白鍵' : prefs.toggleKey.toUpperCase()}</kbd> 暫停／繼續（網頁上也可以）</li>
                  <li>點原文的段落，從那裡開始唸</li>
                  <li><kbd>/</kbd> 提問，🎤 可以用講的</li>
                </ul>
              </section>
            )}
          </>
        )}
      </main>

      {showSettings && (
        <Settings
          keyStatus={keyStatus}
          onKeyStatus={setKeyStatus}
          onClose={() => {
            setShowSettings(false)
            void api.getKeyStatus().then(setKeyStatus)
          }}
        />
      )}
    </div>
  )
}

export type { Segment }
