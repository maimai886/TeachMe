// 網頁上的內容腳本：抽正文、高亮、點擊和按鍵，以及頁面上的 TeachMe 容器（小播放列／側邊欄）。不呼叫 AI。
import { startPageAgent, stopPageAgent } from '../lib/content/page'
import { TeachMeHost } from '../lib/sidebar/host'
import { RELOAD_MSG, safeSend, watchAlive } from '../lib/alive'
import type { FromPage, HostAction } from '../lib/messages'

const NOTICE_TAG = 'teachme-updated'

/** 擴充更新後舊的 TeachMe 收掉了：在原本的位置放一個小提示，按一下重新整理 */
function showUpdatedNotice(spot: { right: number; bottom: number }): void {
  if (document.querySelector(NOTICE_TAG)) return
  const el = document.createElement(NOTICE_TAG)
  el.style.cssText = 'all: initial;'
  const root = el.attachShadow({ mode: 'closed' })
  root.innerHTML = `<style>
.n { position: fixed; z-index: 2147483646; display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 14px; border-radius: 14px;
  background: #fff; color: #222; border: 1px solid #ddd; box-shadow: 0 4px 16px rgba(0,0,0,.18);
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'PingFang TC', 'Noto Sans TC', sans-serif; animation: in .2s ease-out; }
button { all: unset; cursor: pointer; padding: 5px 10px; border-radius: 9px; font-weight: 600; }
.r { background: #4f5bd5; color: #fff; }
.x { color: #888; padding: 5px 7px; }
@keyframes in { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { .n { animation: none; } }
@media (prefers-color-scheme: dark) { .n { background: #24262e; color: #eee; border-color: #3a3d48; } }
</style><div class="n" role="status">TeachMe 已更新，重新整理頁面即可使用<button class="r">重新整理</button><button class="x" aria-label="關閉">×</button></div>`
  const box = root.querySelector<HTMLDivElement>('.n')!
  box.style.right = `${Math.max(8, spot.right)}px`
  box.style.bottom = `${Math.max(8, spot.bottom)}px`
  root.querySelector('.r')!.addEventListener('click', () => location.reload())
  root.querySelector('.x')!.addEventListener('click', () => el.remove())
  document.documentElement.append(el)
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    // 只在最上層的頁面放 TeachMe（iframe 裡的網頁不放）
    if (window.top !== window) return
    // 擴充更新後重新注入：舊版留下的容器和提示先拿掉（舊的內容腳本自己偵測到失效時也會收掉）
    for (const el of document.querySelectorAll(`teachme-host, ${NOTICE_TAG}, [data-teachme-glide]`)) el.remove()
    document.getElementById('teachme-push-style')?.remove()

    const host = new TeachMeHost(
      async () => {
        // 瀏覽器剛啟動時背景可能還沒準備好：重試幾次
        let tabId: number | undefined
        for (let i = 0; i < 10 && tabId === undefined; i++) {
          tabId = await safeSend<number>({ bg: 'myTabId' })
          if (tabId === undefined) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
        }
        return `${chrome.runtime.getURL('/sidebar.html')}?tabId=${tabId ?? ''}`
      },
      (layout) => void safeSend({ tm: 'layout', layout } satisfies FromPage)
    )
    const onHost = (a: HostAction) => {
      if (a.type === 'layout') host.setLayout(a.layout)
      else if (a.type === 'push') host.setPush(a.push)
      else if (a.type === 'miniSize') host.setMiniSize(a.width, a.height)
      else if (a.type === 'drag') host.drag(a.kind, a.x, a.y)
      else if (a.type === 'hide') host.hide()
      else if (a.type === 'toggle') host.toggle()
    }
    startPageAgent({ host: onHost, bubble: (rect, text) => host.bubble(rect, text) })
    void host.init()

    // 舊 iframe 的「重新整理」按鈕
    window.addEventListener('message', (e) => {
      if (e.data === RELOAD_MSG && e.origin.startsWith('chrome-extension://')) location.reload()
    })

    // 擴充重新載入或更新：這個內容腳本失效了。收掉高亮、播放列、iframe（語音跟著 iframe 停），
    // 新版有重新注入就交給新版；沒有的話在原位置提示重新整理
    watchAlive(() => {
      const wasVisible = host.visible
      const spot = host.miniSpot
      stopPageAgent()
      host.destroy()
      if (wasVisible && !document.querySelector('teachme-host')) showUpdatedNotice(spot)
    })
  }
})
