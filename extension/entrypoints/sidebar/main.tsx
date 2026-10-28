// 頁面上 TeachMe 容器裡的 iframe：小播放列和側邊欄是同一個頁面（同一個播放引擎），切換時播放不會中斷
import { createRoot } from 'react-dom/client'
import App from '../../lib/panel/App'
import { isInvalidated, RELOAD_MSG, watchAlive } from '../../lib/alive'
import '../../lib/styles.css'
import '../../lib/panel.css'

const root = createRoot(document.getElementById('root')!)
root.render(<App />)

// 擴充重新載入或更新後，這個舊 iframe 還留在分頁上：不再丟出未處理的錯誤，停掉語音，
// 換成「已更新」提示（頁面上的舊內容腳本通常會先把整個 iframe 收掉）
let dead = false
function retire(): void {
  if (dead) return
  dead = true
  try {
    chrome.tts.stop()
  } catch {
    /* 已經失效 */
  }
  root.unmount()
  const box = document.createElement('div')
  box.className = 'mini retired'
  box.innerHTML = '<div class="mini-bar"><span class="mini-status">TeachMe 已更新，重新整理頁面即可使用</span><button class="btn primary mini-interpret">重新整理</button></div>'
  box.querySelector('button')!.addEventListener('click', () => parent.postMessage(RELOAD_MSG, '*'))
  document.getElementById('root')!.replaceChildren(box)
}
addEventListener('unhandledrejection', (e) => {
  if (!isInvalidated(e.reason)) return
  e.preventDefault()
  retire()
})
addEventListener('error', (e) => {
  if (!isInvalidated(e.error ?? e.message)) return
  e.preventDefault()
  retire()
})
watchAlive(retire)
