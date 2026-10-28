import { useEffect, useRef, useState } from 'react'
import { IconClose, IconSend } from './Icons'

/** 浮在播放列上方的提問框。打開時先暫停，送出後由講課引擎回答並唸出來 */
export function AskBox(props: { onSubmit: (q: string) => void; onClose: () => void; busy: boolean }) {
  const [q, setQ] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!q.trim() || props.busy) return
    props.onSubmit(q.trim())
    setQ('')
  }
  return (
    <form
      className="askbox"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') props.onClose()
      }}
    >
      <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} placeholder="問老師一個問題…（Esc 關閉）" />
      <button className="icon-btn primary-icon" type="submit" disabled={!q.trim() || props.busy} aria-label="送出">
        <IconSend />
      </button>
      <button className="icon-btn" type="button" onClick={props.onClose} aria-label="關閉">
        <IconClose />
      </button>
    </form>
  )
}
