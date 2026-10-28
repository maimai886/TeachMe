import type { Status } from '../engine/player'
import { IconAsk, IconNext, IconPause, IconPlay, IconPrev } from './Icons'

const STATUS_TEXT: Record<Status, string> = {
  idle: '準備好了',
  playing: '播放中',
  paused: '已暫停',
  waiting: '準備內容中…',
  asking: '思考中…',
  answering: '回答中',
  finished: '播完了'
}

/** 底部播放列：上一段／播放暫停／下一段、進度（可拖）、講稿產生進度、右側放設定 */
export function PlayerBar(props: {
  status: Status
  index: number
  total: number
  /** 原文段落數，講稿還沒產生時拿來顯示 */
  segmentCount: number
  /** 講稿產生進度 0–1；null 表示沒在產生 */
  generating: number | null
  /** 不能播的原因和修正動作；null 表示可以播（▶ 永遠可以按：有原因時按下去做修正動作） */
  hint: { reason: string; fixLabel?: string } | null
  onToggle: () => void
  onPrev: () => void
  onNext: () => void
  onSeek: (index: number) => void
  onAsk: () => void
  children?: React.ReactNode
}) {
  const started = props.status !== 'idle'
  const playing = props.status === 'playing' || props.status === 'waiting'
  const total = Math.max(props.total, 1)
  const pos = Math.min(props.index, total - 1)
  const pct = props.total ? ((pos + 1) / total) * 100 : 0
  return (
    <footer className="player">
      <div className="transport">
        <button className="icon-btn" onClick={props.onPrev} disabled={!started} title="上一段（←）" aria-label="上一段">
          <IconPrev />
        </button>
        <button
          className={`play-btn ${!started ? 'pulse' : ''}`}
          onClick={props.onToggle}
          title={started ? '暫停／繼續（空白鍵）' : props.hint ? `${props.hint.reason}${props.hint.fixLabel ? `\n按一下：${props.hint.fixLabel}` : ''}` : '開始'}
          aria-label={playing ? '暫停' : '播放'}
        >
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        <button className="icon-btn" onClick={props.onNext} disabled={!started} title="下一段（→）" aria-label="下一段">
          <IconNext />
        </button>
      </div>

      <div className="timeline">
        <div className="timeline-top">
          <span className="state">{started ? STATUS_TEXT[props.status] : props.hint ? (props.hint.fixLabel ? `${props.hint.reason}・按 ▶ ${props.hint.fixLabel}` : props.hint.reason) : '按 ▶ 開始'}</span>
          <span className="count">
            {started && props.total
              ? `${Math.min(props.index + 1, props.total)} / ${props.total} 段`
              : `${props.total || props.segmentCount} 段`}
            {props.generating !== null && <em>　講稿 {Math.round(props.generating * 100)}%</em>}
          </span>
        </div>
        <div className="track">
          {props.generating !== null && <div className="track-buffer" style={{ width: `${props.generating * 100}%` }} />}
          <div className="track-fill" style={{ width: `${started ? pct : 0}%` }} />
          <input
            type="range"
            min={0}
            max={total - 1}
            value={pos}
            disabled={!started || !props.total}
            onChange={(e) => props.onSeek(Number(e.target.value))}
            aria-label="進度"
          />
        </div>
      </div>

      <div className="player-tools">
        {props.children}
        <button className="btn ghost ask-btn" onClick={props.onAsk} disabled={!started} title="提問（/）">
          <IconAsk /> <span>提問</span>
        </button>
      </div>
    </footer>
  )
}
