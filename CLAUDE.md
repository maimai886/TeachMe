# TeachMe — AI session 入口

Chrome 擴充（Manifest V3）：把網頁、PDF、Word 用語音講出來。白話解說（AI）或原文朗讀，原文兩層高亮（段落＋目前分句），空白鍵暫停、點原文跳過去、隨時提問。**原網頁是主角**：平常只有頁面上的小播放列（基本操作都在上面），需要詳細設定才展開側邊欄；不用 Chrome 的 Side Panel。使用者只看繁體中文（台灣用語），有 ADHD：回覆短、第一行寫動作、多步驟編號。不要預設任何人設（「老師」只是其中一個講解風格），介面文字一律中性。

舊的 Electron 桌面版在 `src/`（tag `desktop-v0`），擴充追上之後刪掉；新功能只做在 `extension/`。

## 架構（WXT + React + TypeScript，`extension/` → `dist/`）

| 路徑 | 內容 |
|---|---|
| `entrypoints/background.ts` | service worker：**所有 AI 呼叫**、解讀、快取、右鍵「用 TeachMe 開啟」PDF、點圖示切換頁面上的 TeachMe（內容腳本還沒載入就注入）、不能放的頁面改跳 `notice.html` 說明 |
| `lib/sidebar/host.ts` | 頁面上的容器（網頁和檢視頁共用）：Shadow DOM 裡**一個** iframe（`sidebar.html`），在「小播放列」（浮動、可拖、捲動變淡）和「側邊欄」（推開原頁 ≤30%、太窄改浮動、可拉寬度）之間切換，播放不中斷；推開時處理絕對定位版面和右側固定元素（關掉時還原）；補充泡泡 |
| `entrypoints/sidebar/` → `lib/panel/App.tsx` | iframe 裡的 App：`layout` 是 mini 時只畫 `MiniBar`，sidebar 時畫完整內容（播放控制在頂端）。抽正文（不花錢）、解讀範圍＋費用估算＋「開始解讀」（唯一會呼叫 AI 的地方）、播放、結果、提問、設定。`?tabId=` 指定它控制的分頁 |
| `entrypoints/content.ts` → `lib/content/` | 網頁上：`extract.ts`（Readability 選正文＋雜訊過濾）、`textmap.ts`（段落文字每個字對回頁面文字節點）、`page.ts`（CSS Custom Highlight 兩層高亮、需要時才捲動、點擊跳段、空白鍵、SPA 換頁偵測） |
| `entrypoints/viewer/` → `lib/pdf/` | 檔案檢視頁（一樣用 host 放小播放列／側邊欄）：PDF（pdf.js、`pdfSegments.ts` 字位置對到文字層 span、`pdfFigures.ts` 找圖）、DOCX（mammoth，沿用網頁的 textmap 和高亮） |
| `entrypoints/mic/` | 一次性麥克風授權頁（iframe 不能跳授權視窗；授權屬於擴充的 origin，所有網站共用） |
| `lib/messages.ts` | 面板 ↔ 頁面的訊息；檢視頁是擴充頁面，走 runtime 廣播加 `target` 分頁 id |
| `lib/interpret.ts`、`lib/lecture.ts`、`lib/shared/playlist.ts` | 使用者選的範圍（Coverage）：全頁解讀（預設，開場＋逐段＋圖片在原位＋收尾，一份從頭播到尾的講稿）／只解讀選取的部分／只解析圖片；內部分成 summary／paragraphs／images／selection 各自快取、各有固定 JSON schema；每句講稿引用原文分句 id；舊版沒有開場講稿的重點快取視為沒解讀過；快取 key＝頁面＋範圍＋風格＋詳細程度＋模型，可中途停止、下次接著做 |
| `lib/llm/` | AI 來源（Claude 用 `dangerouslyAllowBrowser`、OpenAI、Gemini、OpenAI 相容），JSON 退回、不能看圖、錯誤訊息（含 Ollama 要設 `OLLAMA_ORIGINS`） |
| `lib/store.ts` | 設定和金鑰：`chrome.storage.local`；解讀結果：IndexedDB |
| `lib/engine/` | `player.ts`（整句送進語音、分句和字只用來高亮、暫停從分句開頭接著唸、點擊跳段、解讀中等待）、`speech.ts`（chrome.tts；有 word 事件就精準對位，沒有就用字的權重＋每個聲音自我校正的速率推算）、`original.ts`（原文朗讀，字數不變）、`prefs.ts` |
| `lib/shared/` | 型別、`styles.ts`（講解風格是資料）、`sentences.ts`（分句／唸的單位，不改字數）、`chinese.ts`（簡繁判斷、簡轉繁，opencc 字典大，不要被內容腳本引用）、`text.ts`（康熙部首字修正） |

## 指令

```bash
npm run ext:build       # 建置到 dist/（Chrome「載入未封裝項目」選 dist）
npm run ext:typecheck
```

測試：Chrome 的工具列按不到，測試時用擴充頁面送 `{ tm: 'host', action: { type: 'toggle' } }` 給分頁。開發旗標存在 `chrome.storage.local`：`fakeLlm`（不呼叫 AI）、`devBaseUrls`（OpenAI／Gemini 指到假伺服器）、`devNoWordEvents`（測時間推算對位）。品牌版 Chrome 不能用 `--load-extension`，自動測試要用 Chrome for Testing（`npx @puppeteer/browsers install chrome@stable`）加 `--load-extension=dist --remote-debugging-port`。pdf.js 的渲染在背景分頁會停（靠 requestAnimationFrame），測試時要把檢視頁切到前景。

## 規則

- 金鑰不能寫死、不能 commit。
- AI 絕不自動呼叫：只有「開始解讀」和提問會呼叫；沒有金鑰時不能產生假資料（假資料只在 `fakeLlm` 旗標下）。
- 不能弄壞原網頁排版：高亮只用 CSS Custom Highlight（不插入元素），提示用浮在頁面上的元素；側邊欄推開原頁時改過的樣式都要能還原。
- iframe 的 `color-scheme` 和網頁不同時 Chrome 會把 iframe 畫成不透明：小播放列一律 `color-scheme: normal`。
- 測試用的 Chrome for Testing 個人資料會快取舊的 service worker：每次啟動前清掉 `Service Worker` 資料夾。
- 本機 `old-local-master`、`old-local-origin` 分支是舊書店系統紀錄，不要刪、不要推；GitHub 上的 `master` 分支不要動。

## 下一步

1. 雲端語音（Azure Speech，WordBoundary 精準對位；介面預留給 ElevenLabs、Google Cloud TTS），設定頁填金鑰和地區
2. 用真的金鑰或本機 Ollama 跑一次完整解讀，調提示詞和每批字數
3. 品牌版 Chrome 的 Google 線上聲音實測時間推算對位（Chrome for Testing 沒有這些聲音）
4. 刪掉 Electron 版（`src/`、`electron.vite.config.ts`、相關套件）
5. PPT（LibreOffice 轉 PDF 需要本機程式，擴充做不到，要另想辦法）
