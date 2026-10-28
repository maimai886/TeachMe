// 網頁上的內容腳本：只負責抽正文、高亮、點擊和按鍵（不呼叫 AI）。
import { startPageAgent } from '../lib/content/page'

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    startPageAgent()
  }
})
