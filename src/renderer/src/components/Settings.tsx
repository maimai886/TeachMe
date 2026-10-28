import { useState } from 'react'
import type { KeyStatus } from '@shared/types'

export function Settings(props: {
  keyStatus: KeyStatus | null
  onKeyStatus: (s: KeyStatus) => void
  onClose: () => void
}) {
  const [key, setKey] = useState('')
  const saveKey = async (value: string) => {
    props.onKeyStatus(await window.teachme.setApiKey(value))
    setKey('')
  }

  const src = props.keyStatus?.source
  return (
    <div className="modal-bg" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>設定</h2>

        <section>
          <h3>Claude API 金鑰</h3>
          <p className="muted">
            目前：{src === 'settings' ? '已存在 App 設定（加密）' : src === 'env' ? '使用環境變數 ANTHROPIC_API_KEY' : src === 'fake' ? '測試模式（TEACHME_FAKE_LLM=1，不呼叫 API）' : '沒有金鑰'}
          </p>
          <div className="row">
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" />
            <button className="primary" disabled={!key.trim()} onClick={() => saveKey(key)}>
              儲存
            </button>
            {src === 'settings' && <button onClick={() => saveKey('')}>清除</button>}
          </div>
        </section>

        <div className="row end">
          <button onClick={props.onClose}>關閉</button>
        </div>
      </div>
    </div>
  )
}
