import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyStatus, LectureItem } from '@shared/types'
import { LessonPlayer, type PlayerState, type Range } from './engine/player'
import { PdfSource } from './sources/pdfSource'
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

  const openData = useCallback(
    async (data: Uint8Array, name: string) => {
      if (!viewerRef.current) return
      if (source) void window.teachme.cancelGenerate(source.docKey)
      player?.dispose()
      source?.dispose()
      setPlayer(null)
      setSource(null)
      setLecture(EMPTY_LECTURE)
      setLoading(`正在開啟 ${name}…`)
      try {
        const src = await PdfSource.open(data, name, viewerRef.current)
        const p = new LessonPlayer(src)
        await Speaker.whenVoicesReady()
        const prefs = loadVoicePrefs()
        p.speaker.rate = prefs.rate
        p.speaker.voice = prefs.voice
        const cached = await window.teachme.loadLecture(src.docKey)
        if (cached) {
          p.setItems(cached.items, false)
          setLecture({ ...EMPTY_LECTURE, items: cached.items, complete: cached.complete, progress: cached.complete ? 1 : 0 })
        }
        setSource(src)
        setPlayer(p)
      } catch (e) {
        setLecture({ ...EMPTY_LECTURE, error: `開不了這個檔案：${e instanceof Error ? e.message : String(e)}` })
      } finally {
        setLoading(null)
      }
    },
    [source, player]
  )

  const pickFile = async () => {
    const f = await window.teachme.openFile()
    if (f) await openData(f.data, f.name)
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = [...e.dataTransfer.files].find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
    if (!file) return setLecture({ ...EMPTY_LECTURE, error: '目前只支援 PDF' })
    await openData(new Uint8Array(await file.arrayBuffer()), file.name)
  }

  const startLesson = () => {
    if (!source || !player) return
    if (!lecture.complete) {
      setLecture((l) => ({ ...l, generating: true, error: null }))
      player.setItems(lecture.items, true)
      void window.teachme.generateLecture({ docKey: source.docKey, title: source.title, segments: source.segments })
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
        <div className="title">{source?.title ?? 'TeachMe'}</div>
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
        <button onClick={() => setShowSettings(true)} className={keyStatus?.hasKey ? '' : 'warn'}>
          設定{keyStatus?.hasKey ? '' : '（缺金鑰）'}
        </button>
      </header>

      <main className="viewer-wrap">
        <div className="viewer" ref={viewerRef} />
        {!source && !loading && (
          <div className="empty">
            <p>把 PDF 拖進來，或按左上角「開啟 PDF」</p>
            <p className="hint">之後會支援網頁、PPT、Word</p>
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
