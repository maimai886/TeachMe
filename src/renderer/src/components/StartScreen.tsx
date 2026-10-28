import { useState } from 'react'
import type { KeyStatus } from '@shared/types'
import { IconClose, IconGlobe, IconUpload } from './Icons'

/** 唯一的入口：拖 PDF、選檔案，或貼網址 */
export function StartScreen(props: {
  keyStatus: KeyStatus | null
  error: string | null
  onPickFile: () => void
  onOpenUrl: (url: string) => void
  onOpenSettings: () => void
  /** 已經開著文件時才有：關掉這個入口回到原本的文件 */
  onClose?: () => void
}) {
  const [url, setUrl] = useState('')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (url.trim()) props.onOpenUrl(url.trim())
  }
  return (
    <div className={`start ${props.onClose ? 'overlay' : ''}`}>
      <div className="start-card">
        {props.onClose && (
          <button className="icon-btn start-close" onClick={props.onClose} aria-label="關閉">
            <IconClose />
          </button>
        )}
        <h1>想學什麼？</h1>
        <p className="lead">放進一份文件或一個網頁，用語音講給你聽：可以白話解說，也可以逐字朗讀原文。講到哪裡就亮哪裡，隨時可以暫停發問。</p>

        <button className="dropzone-box" onClick={props.onPickFile}>
          <IconUpload />
          <span className="dz-title">把 PDF 拖到這裡</span>
          <span className="dz-sub">或點一下選擇檔案</span>
        </button>

        <div className="or"><span>或</span></div>

        <form className="url-row" onSubmit={submit}>
          <span className="url-icon"><IconGlobe /></span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="貼上文章網址，例如 zh.wikipedia.org/wiki/光合作用"
            spellCheck={false}
            autoFocus
          />
          <button className="btn primary" type="submit" disabled={!url.trim()}>
            開啟
          </button>
        </form>

        {props.error && <div className="banner error">{props.error}</div>}

        <div className="start-foot">
          {props.keyStatus?.source === 'fake' ? (
            <span className="mode-chip test">測試模式：解說是假資料，不呼叫 AI</span>
          ) : props.keyStatus && !props.keyStatus.hasKey ? (
            <>
              <span className="mode-chip warn">未設定 AI：可以逐字朗讀原文</span>
              <button className="link" onClick={props.onOpenSettings}>設定 AI</button>
            </>
          ) : (
            <span className="muted">PPT、Word 之後支援</span>
          )}
        </div>
      </div>
    </div>
  )
}
