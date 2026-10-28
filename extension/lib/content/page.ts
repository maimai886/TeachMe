// 網頁上的 TeachMe：抽正文、兩層高亮（段落淡色＋目前這一小句明顯）、自動捲動、點原文跳過去、空白鍵暫停。
// 高亮用 CSS Custom Highlight API（CSS.highlights）畫在 Range 上，不插入任何元素，不改變網頁排版。
import type { ExtractResult, FromPage, HighlightCmd, HostAction, ToPage } from '../messages'
import { extract, mapped, selectedIds, waitStable } from './extract'
import { indexOf, rangeOf } from './textmap'
import { Glide } from './glide'
import { safeSend } from '../alive'

const STYLE_ID = 'teachme-style'
const IMG_ATTR = 'data-teachme-hl'
const SEG_ATTR = 'data-teachme-seg'

let active = false
let toggleKey = ' '
let marker: HTMLDivElement | null = null
let currentSeg: string | null = null
let urlTimer = 0
/** 目前這一小句：浮動色塊，換句時滑過去 */
let glide: Glide | null = null
const clauseLayer = () => (glide ??= new Glide())

const send = (msg: FromPage) => void safeSend(msg)

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  // ::highlight 只改背景色，不會蓋住字；淺色、深色網頁都看得到（半透明黃＋橘）
  style.textContent = `
::highlight(teachme-para){background-color:rgba(255,214,10,.16)}
::highlight(teachme-word){background-color:rgba(255,120,0,.55)}
img[${IMG_ATTR}]{outline:4px solid rgba(255,176,0,.9)!important;outline-offset:3px!important}
html.teachme-active [${SEG_ATTR}]:hover{outline:1px dashed rgba(255,150,0,.7);outline-offset:3px;cursor:pointer}
`
  ;(document.head ?? document.documentElement).append(style)
}

const supportsHighlights = () => typeof CSS !== 'undefined' && 'highlights' in CSS

function setHighlight(name: string, ranges: Range[]): void {
  if (!supportsHighlights()) return
  if (!ranges.length) CSS.highlights.delete(name)
  else CSS.highlights.set(name, new Highlight(...ranges))
}

function clearAll(): void {
  setHighlight('teachme-para', [])
  clauseLayer().set([])
  setHighlight('teachme-word', [])
  for (const el of document.querySelectorAll(`[${IMG_ATTR}]`)) el.removeAttribute(IMG_ATTR)
}

/** 只有快離開畫面時才捲（不要每句都跳） */
function scrollIntoViewIfNeeded(rect: DOMRect, force: boolean): void {
  const margin = Math.min(140, innerHeight * 0.18)
  const out = rect.top < margin || rect.bottom > innerHeight - margin
  if (!out && !force) return
  if (!out && force && rect.top > 0 && rect.bottom < innerHeight) return
  window.scrollBy({ top: rect.top - innerHeight * 0.35, behavior: 'smooth' })
}

export function highlight(cmd: HighlightCmd): void {
  ensureStyle()
  if (!cmd.segId) {
    clearAll()
    currentSeg = null
    return
  }
  const m = mapped.get(cmd.segId)
  if (!m || !m.el.isConnected) return
  const newSeg = cmd.segId !== currentSeg
  currentSeg = cmd.segId
  if (!m.map) {
    // 圖片：外框
    clearAll()
    m.el.setAttribute(IMG_ATTR, '')
    if (newSeg) scrollIntoViewIfNeeded(m.el.getBoundingClientRect(), true)
    return
  }
  for (const el of document.querySelectorAll(`[${IMG_ATTR}]`)) el.removeAttribute(IMG_ATTR)
  const para = rangeOf(m.map, 0, m.map.text.length)
  setHighlight('teachme-para', para ? [para] : [])
  const clauseRanges = (cmd.clauses ?? []).map((c) => rangeOf(m.map!, c.start, c.end)).filter((r): r is Range => !!r)
  clauseLayer().set(clauseRanges)
  const clause = clauseRanges[0] ?? null
  const word = cmd.word ? rangeOf(m.map, cmd.word.start, cmd.word.end) : null
  setHighlight('teachme-word', word ? [word] : [])
  const target = clause ?? para
  if (target && (cmd.scroll || newSeg || clause)) {
    const rects = target.getClientRects()
    const rect = rects.length ? rects[0] : target.getBoundingClientRect()
    scrollIntoViewIfNeeded(rect, newSeg || !!cmd.scroll)
  }
}

export function tagSegments(): void {
  for (const el of document.querySelectorAll(`[${SEG_ATTR}]`)) el.removeAttribute(SEG_ATTR)
  for (const [id, m] of mapped) m.el.setAttribute(SEG_ATTR, id)
}

const editable = (el: EventTarget | null) =>
  el instanceof HTMLElement && !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')

function onKey(e: KeyboardEvent): void {
  if (!active || editable(e.target) || e.metaKey || e.ctrlKey) return
  if (e.key !== toggleKey && e.key !== '/') return
  e.preventDefault()
  e.stopPropagation()
  send(e.key === toggleKey ? { tm: 'toggle' } : { tm: 'ask' })
}

/** 點原文：從點到的那個字開始唸。連結、按鈕照原本的功能；按住 Alt 點連結才跳過去唸 */
function onClick(e: MouseEvent): void {
  if (!active || e.button !== 0) return
  const t = e.target as HTMLElement | null
  const segEl = t?.closest(`[${SEG_ATTR}]`)
  if (!segEl) return
  const interactive = t?.closest('a, button, input, select, textarea, label, summary, [role="button"], [role="link"]')
  if (interactive && !e.altKey) return
  if (window.getSelection()?.toString()) return // 在選字
  const id = segEl.getAttribute(SEG_ATTR)!
  const m = mapped.get(id)
  if (!m) return
  let offset = 0
  const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY)
  if (caret && m.map) offset = indexOf(m.map, caret.offsetNode, caret.offset)
  if (interactive) e.preventDefault()
  send({ tm: 'jump', segId: id, offset })
}

/** 滑鼠移到段落上：左邊顯示一個小 ▶（浮在頁面上，不佔排版空間） */
function onMove(e: MouseEvent): void {
  if (!active) return hideMarker()
  const segEl = (e.target as HTMLElement | null)?.closest?.(`[${SEG_ATTR}]`)
  if (!segEl) return hideMarker()
  if (!marker) {
    marker = document.createElement('div')
    marker.textContent = '▶'
    marker.setAttribute('aria-hidden', 'true')
    Object.assign(marker.style, {
      position: 'absolute', zIndex: '2147483647', pointerEvents: 'none', font: '11px/1 system-ui', color: '#ff9600',
      background: 'rgba(255,255,255,.9)', borderRadius: '4px', padding: '2px 3px', boxShadow: '0 1px 3px rgba(0,0,0,.25)'
    })
    document.documentElement.append(marker)
  }
  const r = segEl.getBoundingClientRect()
  marker.style.left = `${Math.max(2, r.left + scrollX - 22)}px`
  marker.style.top = `${r.top + scrollY}px`
  marker.style.display = 'block'
}

function hideMarker(): void {
  if (marker) marker.style.display = 'none'
}

function setActive(a: boolean): void {
  active = a
  document.documentElement.classList.toggle('teachme-active', a)
  if (!a) hideMarker()
}

/** 網址變了（SPA、hash 路由、上一頁）：清掉高亮，通知面板重新抓 */
function watchUrl(): void {
  let last = location.href
  const check = () => {
    if (location.href === last) return
    last = location.href
    clearAll()
    mapped.clear()
    currentSeg = null
    send({ tm: 'page-changed', url: last })
  }
  window.addEventListener('popstate', check)
  window.addEventListener('hashchange', check)
  urlTimer = window.setInterval(check, 700)
}

export interface PageHooks {
  host(action: HostAction): void
  bubble(rect: { left: number; top: number; bottom: number } | null, text?: string): void
}

/** 某段在頁面上的位置（頁面座標），補充泡泡放在它下面 */
export function segmentRect(segId: string): { left: number; top: number; bottom: number } | null {
  const m = mapped.get(segId)
  if (!m || !m.el.isConnected) return null
  const r = m.el.getBoundingClientRect()
  return { left: r.left + scrollX, top: r.top + scrollY, bottom: r.bottom + scrollY }
}

/** 擴充失效（重新載入、更新）：收掉這個舊內容腳本在頁面上留下的東西，不再接收事件 */
export function stopPageAgent(): void {
  setActive(false)
  clearAll()
  glide?.destroy()
  glide = null
  mapped.clear()
  window.removeEventListener('keydown', onKey, true)
  document.removeEventListener('click', onClick, true)
  document.removeEventListener('mousemove', onMove)
  clearInterval(urlTimer)
  for (const el of document.querySelectorAll(`[${SEG_ATTR}]`)) el.removeAttribute(SEG_ATTR)
  document.getElementById(STYLE_ID)?.remove()
}

export function startPageAgent(hooks: PageHooks): void {
  watchUrl()
  window.addEventListener('keydown', onKey, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('mousemove', onMove, { passive: true })
  chrome.runtime.onMessage.addListener((msg: ToPage, _sender, reply) => {
    if (msg.target !== undefined) return // 給檢視頁的
    switch (msg.tm) {
      case 'extract':
        void waitStable().then(() => {
          try {
            const r = extract()
            tagSegments()
            reply({ url: location.href, title: r.title, segments: r.segments } satisfies ExtractResult)
          } catch (err) {
            reply({ url: location.href, title: document.title, segments: [], error: String(err) } satisfies ExtractResult)
          }
        })
        return true
      case 'highlight':
        highlight(msg.cmd)
        reply(true)
        return
      case 'state':
        toggleKey = msg.toggleKey || ' '
        setActive(msg.active)
        reply(true)
        return
      case 'selection':
        reply(selectedIds())
        return
      case 'host':
        hooks.host(msg.action)
        reply(true)
        return
      case 'bubble':
        hooks.bubble(msg.segId && msg.text ? segmentRect(msg.segId) : null, msg.text ?? undefined)
        reply(true)
        return
    }
  })
}
