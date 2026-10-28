import { defineConfig } from 'wxt'

// TeachMe Chrome 擴充（Manifest V3）。原始碼在 extension/，建置到 dist/（在 Chrome「載入未封裝項目」選這個資料夾）
export default defineConfig({
  srcDir: 'extension',
  publicDir: 'extension/public',
  outDir: 'dist',
  outDirTemplate: '',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'TeachMe',
    description: '把網頁和 PDF 用語音講給你聽：白話解說或原文朗讀，唸到哪裡亮到哪裡，隨時暫停提問。',
    permissions: ['storage', 'unlimitedStorage', 'tts', 'tabs', 'activeTab', 'scripting', 'contextMenus'],
    // 各家 AI 的 API、本機 Ollama／LM Studio（http://localhost/*），以及下載網頁圖片和 PDF
    host_permissions: ['<all_urls>'],
    action: { default_title: '打開／收起 TeachMe' },
    commands: {
      _execute_action: { suggested_key: { default: 'Alt+T', mac: 'Alt+T' }, description: '打開／收起 TeachMe' }
    },
    // sidebar.html 會以 iframe 放進網頁裡，所以要開放給網頁載入
    web_accessible_resources: [{ resources: ['sidebar.html', 'viewer.html', 'pdfjs/*'], matches: ['<all_urls>'] }]
  }
})
