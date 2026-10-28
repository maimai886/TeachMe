// TeachMe 檔案檢視頁：開 PDF（網址或本機）和 Word（.docx）。PDF 用 pdf.js 照原版面顯示，DOCX 用 mammoth 轉成 HTML。
// 和網頁一樣由側邊面板控制（訊息走 runtime 廣播，target 是這個分頁的 id）。
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import mammoth from 'mammoth'
import type { Segment } from '../../lib/shared/types'
import type { ExtractResult, FromPage, ToPage } from '../../lib/messages'
import { PdfDoc } from '../../lib/pdf/pdfDoc'
import { mapped, isNoise } from '../../lib/content/extract'
import { buildTextMap } from '../../lib/content/textmap'
import { highlight as highlightMapped, segmentRect as mappedRect, tagSegments } from '../../lib/content/page'
import { TeachMeHost } from '../../lib/sidebar/host'
import { clausesOf } from '../../lib/shared/sentences'
import '../../lib/styles.css'
import './viewer.css'

type Doc =
  | { kind: 'pdf'; pdf: PdfDoc; name: string }
  | { kind: 'docx'; segments: Segment[]; docKey: string; title: string; name: string }

let current: Doc | null = null
let myTabId: number | undefined
/** 和網頁一樣的 TeachMe 容器（小播放列／側邊欄） */
const host = new TeachMeHost(
  async () => `${chrome.runtime.getURL('/sidebar.html')}?tabId=${myTabId ?? (await chrome.tabs.getCurrent())?.id}`,
  (layout) => void chrome.runtime.sendMessage({ tm: 'layout', layout } satisfies FromPage).catch(() => {})
)
let ready: Promise<void> = new Promise(() => {})
let markReady: () => void = () => {}
let active = false
let toggleKey = ' '
const send = (msg: FromPage) => chrome.runtime.sendMessage(msg).catch(() => {})

async function sha256(data: ArrayBuffer): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** DOCX：轉成 HTML 放進頁面，用和網頁一樣的方式切段（每個字都對得回頁面） */
async function openDocx(buf: ArrayBuffer, name: string, el: HTMLElement): Promise<Doc> {
  const { value } = await mammoth.convertToHtml({ arrayBuffer: buf })
  el.innerHTML = `<article class="docx">${value}</article>`
  mapped.clear()
  const segments: Segment[] = []
  let n = 0
  for (const b of el.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, table')) {
    if (b.closest('table') && !b.matches('table')) continue
    if (!b.matches('table') && b.querySelector('p, li')) continue
    const map = buildTextMap(b)
    const kind = b.matches('table') ? 'table' : 'text'
    if (!map.text || (kind === 'text' && isNoise(map.text))) continue
    const id = `d-${++n}`
    mapped.set(id, { el: b, map, key: '' })
    segments.push({ id, text: map.text, clauses: kind === 'text' ? clausesOf(map.text, id) : [], ...(kind === 'table' ? { kind } : {}) })
  }
  tagSegments()
  return { kind: 'docx', segments, docKey: `docx-${await sha256(buf)}-s1`, title: name.replace(/\.docx$/i, ''), name }
}

function App() {
  const ref = useRef<HTMLDivElement>(null)
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)

  const open = async (buf: ArrayBuffer, fileName: string) => {
    if (!ref.current) return
    setError(null)
    setLoading(true)
    try {
      if (current?.kind === 'pdf') current.pdf.dispose()
      if (/\.pptx?$/i.test(fileName)) throw new Error('PPT 還不支援（之後會做）。可以先在 PowerPoint 另存成 PDF 再開。')
      if (/\.docx$/i.test(fileName)) current = await openDocx(buf, fileName, ref.current)
      else if (/\.doc$/i.test(fileName)) throw new Error('舊版 .doc 不支援，請另存成 .docx 或 PDF。')
      else {
        const pdf = await PdfDoc.open(new Uint8Array(buf), fileName, ref.current)
        pdf.onJump = (segId, offset) => active && send({ tm: 'jump', segId, offset })
        current = { kind: 'pdf', pdf, name: fileName }
      }
      document.title = `${fileName} - TeachMe`
      setName(fileName)
      markReady()
      if (!host.visible) void host.show()
      // 網址加一個記號，讓面板知道換了檔案（同一個檢視頁可以開好幾次不同的檔案）
      send({ tm: 'page-changed', url: `${location.href.split('#')[0]}#${Date.now()}` })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const src = new URLSearchParams(location.search).get('src')
    if (!src) return
    void (async () => {
      setLoading(true)
      try {
        const res = await fetch(src)
        if (!res.ok) throw new Error(`下載失敗（HTTP ${res.status}）`)
        const fileName = decodeURIComponent(new URL(src).pathname.split('/').pop() || 'document.pdf')
        await open(await res.arrayBuffer(), fileName)
      } catch (e) {
        setError(`打不開這個檔案：${e instanceof Error ? e.message : String(e)}`)
        setLoading(false)
      }
    })()
  }, [])

  const pick = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    input.onchange = async () => {
      const f = input.files?.[0]
      if (f) await open(await f.arrayBuffer(), f.name)
    }
    input.click()
  }

  return (
    <div
      className="viewer-app"
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
      onDrop={async (e) => {
        e.preventDefault()
        setDrag(false)
        const f = e.dataTransfer.files[0]
        if (f) await open(await f.arrayBuffer(), f.name)
      }}
    >
      <header className="v-header">
        <span className="logo">T</span>
        <b>{name || 'TeachMe 檔案'}</b>
        <span className="muted small">PDF、Word（.docx）可以開；PPT 之後支援</span>
        <div className="header-spacer" />
        <button className="btn" onClick={pick}>
          開啟檔案
        </button>
      </header>
      {error && <div className="banner error v-banner">{error}</div>}
      {!name && !loading && (
        <button className="dropzone-box v-drop" onClick={pick}>
          <span className="dz-title">把 PDF 或 Word 檔拖到這裡</span>
          <span className="dz-sub">或點一下選擇檔案；打開後下方會出現 TeachMe 播放列</span>
        </button>
      )}
      {loading && <div className="v-loading"><div className="spinner" /> 開啟中…</div>}
      <div className="v-doc" ref={ref} />
      {drag && <div className="drop-overlay">放開來開啟</div>}
    </div>
  )
}

// 面板送來的指令（只處理給這個分頁的）
void chrome.tabs.getCurrent().then((me) => {
  const myId = me?.id
  myTabId = myId
  ready = new Promise((r) => (markReady = r))
  chrome.runtime.onMessage.addListener((msg: ToPage, _s, reply) => {
    if (!msg || !('tm' in msg) || msg.target !== myId) return
    if (msg.tm === 'extract') {
      void ready.then(() => {
        const d = current!
        const r: ExtractResult =
          d.kind === 'pdf'
            ? { docKey: d.pdf.docKey, url: location.href, title: d.pdf.title, segments: d.pdf.segments }
            : { docKey: d.docKey, url: location.href, title: d.title, segments: d.segments }
        reply(r)
      })
      return true
    }
    if (msg.tm === 'highlight') {
      if (current?.kind === 'pdf') current.pdf.highlight(msg.cmd)
      else if (current?.kind === 'docx') highlightMapped(msg.cmd)
      reply(true)
      return
    }
    if (msg.tm === 'state') {
      active = msg.active
      toggleKey = msg.toggleKey || ' '
      document.documentElement.classList.toggle('teachme-active', active)
      reply(true)
      return
    }
    if (msg.tm === 'images') {
      void (current?.kind === 'pdf' ? current.pdf.loadImages() : Promise.resolve({})).then(reply)
      return true
    }
    if (msg.tm === 'selection') {
      reply([])
      return
    }
    if (msg.tm === 'host') {
      const a = msg.action
      if (a.type === 'layout') host.setLayout(a.layout)
      else if (a.type === 'push') host.setPush(a.push)
      else if (a.type === 'miniSize') host.setMiniSize(a.width, a.height)
      else if (a.type === 'drag') host.drag(a.kind, a.x, a.y)
      else if (a.type === 'hide') host.hide()
      else if (a.type === 'toggle') host.toggle()
      reply(true)
      return
    }
    if (msg.tm === 'bubble') {
      const rect = msg.segId && msg.text ? (current?.kind === 'pdf' ? current.pdf.segmentRect(msg.segId) : mappedRect(msg.segId)) : null
      host.bubble(rect, msg.text ?? undefined)
      reply(true)
      return
    }
  })
})

// 空白鍵暫停／繼續；DOCX 的段落點一下跳過去（PDF 由 PdfDoc 處理）
window.addEventListener(
  'keydown',
  (e) => {
    if (!active || (e.key !== toggleKey && e.key !== '/') || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
    e.preventDefault()
    send(e.key === toggleKey ? { tm: 'toggle' } : { tm: 'ask' })
  },
  true
)
document.addEventListener('click', (e) => {
  if (!active || current?.kind !== 'docx') return
  const el = (e.target as HTMLElement).closest('[data-teachme-seg]')
  const id = el?.getAttribute('data-teachme-seg')
  if (id) send({ tm: 'jump', segId: id, offset: 0 })
})

createRoot(document.getElementById('root')!).render(<App />)
