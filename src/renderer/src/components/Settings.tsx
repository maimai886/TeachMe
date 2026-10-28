import { useEffect, useState } from 'react'
import {
  PROVIDERS,
  type KeyStatus,
  type LlmSettingsView,
  type LlmTask,
  type LlmTestResult,
  type ProviderId
} from '@shared/types'
import { IconClose } from './Icons'

const COMPAT_PRESETS = [
  { label: 'Ollama（本機，免費）', url: 'http://localhost:11434/v1' },
  { label: 'LM Studio（本機，免費）', url: 'http://localhost:1234/v1' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1' }
]

const KEY_HINT: Record<ProviderId, string> = {
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
  gemini: 'AIza…',
  compat: '本機服務可以留空'
}

const SOURCE_TEXT = { settings: '已存（加密）', env: '用環境變數', none: '未設定' } as const

/** 一個用途（講稿／提問）的來源和模型 */
function TaskEditor(props: {
  which: 'script' | 'ask'
  title: string
  hint: string
  task: LlmTask
  onChange: (t: LlmTask) => void
}) {
  const [model, setModel] = useState(props.task.model)
  const [models, setModels] = useState<string[]>([])
  const [listNote, setListNote] = useState<string | null>(null)
  const [test, setTest] = useState<LlmTestResult | 'running' | null>(null)
  useEffect(() => setModel(props.task.model), [props.task.model])
  useEffect(() => {
    void window.teachme.llm.models(props.task.provider).then((r) => setModels(r.models))
  }, [props.task.provider])

  const loadModels = async () => {
    setListNote('讀取中…')
    const r = await window.teachme.llm.models(props.task.provider)
    setModels(r.models)
    setListNote(
      r.error ? `${r.error}（先列出常用的）` : r.live ? `找到 ${r.models.length} 個模型，點輸入框可以選` : '常用模型（可能過時，也可以自己輸入）'
    )
  }
  const commitModel = () => {
    const m = model.trim()
    if (m && m !== props.task.model) props.onChange({ ...props.task, model: m })
  }
  const runTest = async () => {
    commitModel()
    setTest('running')
    setTest(await window.teachme.llm.test(props.which))
  }
  const listId = `models-${props.which}`
  return (
    <section className="task">
      <h3>{props.title}</h3>
      <p className="muted small">{props.hint}</p>
      <div className="row">
        <select
          value={props.task.provider}
          onChange={async (e) => {
            const provider = e.target.value as ProviderId
            const r = await window.teachme.llm.models(provider)
            setModels(r.models)
            setTest(null)
            setListNote(null)
            props.onChange({ provider, model: r.models[0] ?? '' })
          }}
        >
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <input
          type="text"
          list={listId}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          onBlur={commitModel}
          onKeyDown={(e) => e.key === 'Enter' && commitModel()}
          placeholder="模型名稱"
          spellCheck={false}
        />
        <datalist id={listId}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button onClick={loadModels}>抓模型清單</button>
        <button className="primary" onClick={runTest} disabled={test === 'running'}>
          {test === 'running' ? '測試中…' : '測試連線'}
        </button>
      </div>
      {listNote && <p className="muted small">{listNote}</p>}
      {test && test !== 'running' && <p className={`small test-result ${test.ok ? 'ok' : 'bad'}`}>{test.message}</p>}
    </section>
  )
}

/** AI 設定：講稿和提問各自選來源和模型、相容服務的網址、各家金鑰 */
export function Settings(props: { keyStatus: KeyStatus | null; onKeyStatus: (s: KeyStatus) => void; onClose: () => void }) {
  const [view, setView] = useState<LlmSettingsView | null>(null)
  const [keys, setKeys] = useState<Partial<Record<ProviderId, string>>>({})
  const [url, setUrl] = useState('')

  useEffect(() => {
    void window.teachme.llm.get().then((v) => {
      setView(v)
      setUrl(v.compatBaseUrl)
    })
  }, [])

  const refresh = async (v: LlmSettingsView) => {
    setView(v)
    props.onKeyStatus(await window.teachme.getKeyStatus())
  }
  const saveKey = async (p: ProviderId, value: string) => {
    await refresh(await window.teachme.llm.setKey(p, value))
    setKeys((k) => ({ ...k, [p]: '' }))
  }
  const saveUrl = async (u: string) => {
    setUrl(u)
    if (u.trim() && u.trim() !== view?.compatBaseUrl) await refresh(await window.teachme.llm.set({ compatBaseUrl: u.trim() }))
  }

  if (!view) return null
  const usesCompat = view.script.provider === 'compat' || view.ask.provider === 'compat'
  const used = new Set([view.script.provider, view.ask.provider])
  return (
    <div className="modal-bg" onClick={props.onClose}>
      <div className="modal settings" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>AI 設定</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="關閉">
            <IconClose />
          </button>
        </div>
        {view.fake && <p className="banner warn">現在是測試模式（TEACHME_FAKE_LLM=1）：不會真的呼叫 AI，這裡的設定先存著。</p>}

        <TaskEditor
          which="script"
          title="寫講稿"
          hint="要讀懂整份文件、看圖，選能力好的模型。換來源或模型會重新產生講稿。"
          task={view.script}
          onChange={async (t) => refresh(await window.teachme.llm.set({ script: t }))}
        />
        <TaskEditor
          which="ask"
          title="回答提問"
          hint="要快，便宜的小模型就夠。"
          task={view.ask}
          onChange={async (t) => refresh(await window.teachme.llm.set({ ask: t }))}
        />

        {usesCompat && (
          <section className="task">
            <h3>OpenAI 相容服務的網址</h3>
            <div className="chips">
              {COMPAT_PRESETS.map((p) => (
                <button key={p.url} className={`chip ${url === p.url ? 'on' : ''}`} onClick={() => saveUrl(p.url)}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="row">
              <input type="text" value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => saveUrl(url)} spellCheck={false} />
            </div>
          </section>
        )}

        <section className="task">
          <h3>金鑰</h3>
          <p className="muted small">
            用 macOS 鑰匙圈加密存在這台電腦，不會上傳到別的地方。也可以用環境變數（ANTHROPIC_API_KEY、OPENAI_API_KEY、GEMINI_API_KEY）。
          </p>
          {PROVIDERS.map((p) => (
            <div key={p.id} className={`key-row ${used.has(p.id) ? '' : 'dim'}`}>
              <div className="key-name">
                {p.label.replace(/（.*）/, '')}
                <span className={`key-state ${view.keys[p.id]}`}>{SOURCE_TEXT[view.keys[p.id]]}</span>
              </div>
              <div className="row">
                <input
                  type="password"
                  value={keys[p.id] ?? ''}
                  onChange={(e) => setKeys((k) => ({ ...k, [p.id]: e.target.value }))}
                  placeholder={KEY_HINT[p.id]}
                />
                <button className="primary" disabled={!keys[p.id]?.trim()} onClick={() => saveKey(p.id, keys[p.id] ?? '')}>
                  儲存
                </button>
                {view.keys[p.id] === 'settings' && <button onClick={() => saveKey(p.id, '')}>清除</button>}
              </div>
              {p.id === 'gemini' && (
                <p className="muted small">
                  注意：用 Gemini 的免費額度時，Google 可能會拿送出的內容去改進模型（含人工審閱）。機密文件請用付費方案或其他來源。
                </p>
              )}
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}
