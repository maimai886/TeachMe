import { useEffect, useRef } from 'react'
import type { LectureItem } from '@shared/types'
import type { PlayerState, Range } from '../engine/player'
import { IconSpark } from './Icons'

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

/** 右側（窄視窗時在下方）的卡片：老師正在講的話、補充知識、問答 */
export function LessonPanel(props: {
  st: PlayerState
  item: LectureItem | undefined
  segmentCount: number
  error: string | null
  notice?: string | null
  hint: string | null
}) {
  const { st, item } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  // 正在唸的句子保持在看得到的地方
  useEffect(() => {
    scrollRef.current?.querySelector('.sentence')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [st.sentence, st.part])

  const showQa = st.qa && (st.status === 'asking' || st.status === 'answering' || st.status === 'paused')
  return (
    <aside className="panel" ref={scrollRef}>
      {props.error && <div className="banner error">{props.error}</div>}
      {props.notice && <div className="banner notice">{props.notice}</div>}
      {showQa && st.qa && (
        <section className="card qa-card">
          <div className="card-label">你的問題</div>
          <p className="q">{st.qa.question}</p>
          <div className="a">
            {st.status === 'asking' ? (
              <span className="thinking">老師想一下…</span>
            ) : (
              <Highlighted
                text={st.qa.answer}
                sentence={st.answerWord ? { start: 0, end: st.answerWord.end } : null}
                word={st.answerWord}
              />
            )}
          </div>
          {st.status === 'answering' && <div className="card-foot">唸完會自動回到課文</div>}
        </section>
      )}

      {item && st.status !== 'idle' ? (
        <>
          <section className={`card script-card ${st.part === 'script' ? 'active' : ''}`}>
            <div className="card-label">老師正在講</div>
            <p className="script">
              <Highlighted
                text={item.script}
                sentence={st.part === 'script' ? st.sentence : null}
                word={st.part === 'script' ? st.word : null}
              />
            </p>
          </section>
          {item.extra && (
            <section className={`card extra-card ${st.part === 'extra' ? 'active' : ''}`}>
              <div className="card-label"><IconSpark /> 補充知識</div>
              <p>
                <Highlighted
                  text={item.extra}
                  sentence={st.part === 'extra' ? st.sentence : null}
                  word={st.part === 'extra' ? st.word : null}
                />
              </p>
            </section>
          )}
        </>
      ) : (
        <section className="card empty-card">
          <div className="card-label">準備上課</div>
          <p>{props.hint ?? `找到 ${props.segmentCount} 段內容。按下方的 ▶ 開始上課，老師講到哪裡，原文就會亮到哪裡。`}</p>
          <ul className="tips">
            <li><kbd>空白鍵</kbd> 暫停／繼續</li>
            <li><kbd>←</kbd> <kbd>→</kbd> 上一段／下一段</li>
            <li><kbd>/</kbd> 隨時提問</li>
          </ul>
        </section>
      )}
    </aside>
  )
}
