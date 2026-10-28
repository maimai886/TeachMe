// 點圖示時，如果這個頁面不能放 TeachMe，就顯示原因（PDF 的話提供「用 TeachMe 開啟」）
const msg = document.getElementById('msg')!
const actions = document.getElementById('actions')!

const button = (text: string, onClick: () => void, ghost = false) => {
  const b = document.createElement('button')
  b.textContent = text
  if (ghost) b.className = 'ghost'
  b.onclick = onClick
  actions.append(b)
}

void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  const url = tab?.url ?? ''
  if (/\.pdf(\?|#|$)/i.test(url) && /^(https?|file):/.test(url)) {
    document.getElementById('title')!.textContent = '這是 PDF'
    msg.textContent = 'Chrome 內建的 PDF 檢視器裡不能放 TeachMe。用 TeachMe 開啟後，就能照原版面朗讀、高亮和解讀。'
    button('用 TeachMe 開啟', () => void chrome.runtime.sendMessage({ bg: 'openViewer', src: url, tabId: tab.id }).then(() => window.close()))
  } else if (/chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(url)) {
    msg.textContent = 'Chrome 線上應用程式商店不允許擴充在上面執行。'
  } else {
    msg.textContent = '瀏覽器內建的頁面（例如 chrome://、新分頁）不允許擴充在上面執行。打開一般網頁再按一次圖示。'
  }
  button('開啟本機 PDF／Word 檔', () => void chrome.runtime.sendMessage({ bg: 'openViewer' }).then(() => window.close()), true)
})
