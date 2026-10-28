// 網頁上的內容腳本：抽正文、高亮、點擊和按鍵，以及頁面上的 TeachMe 容器（小播放列／側邊欄）。不呼叫 AI。
import { startPageAgent } from '../lib/content/page'
import { TeachMeHost } from '../lib/sidebar/host'
import type { FromPage, HostAction } from '../lib/messages'

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    // 只在最上層的頁面放 TeachMe（iframe 裡的網頁不放）
    if (window.top !== window) return
    const host = new TeachMeHost(
      async () => {
        // 瀏覽器剛啟動時背景可能還沒準備好：重試幾次
        let tabId: number | undefined
        for (let i = 0; i < 10 && tabId === undefined; i++) {
          tabId = (await chrome.runtime.sendMessage({ bg: 'myTabId' }).catch(() => undefined)) as number | undefined
          if (tabId === undefined) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
        }
        return `${chrome.runtime.getURL('/sidebar.html')}?tabId=${tabId ?? ''}`
      },
      (layout) => void chrome.runtime.sendMessage({ tm: 'layout', layout } satisfies FromPage).catch(() => {})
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
  }
})
