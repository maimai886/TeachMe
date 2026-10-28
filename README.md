# TeachMe

Chrome 擴充：把網頁、PDF、Word 用語音講給你聽。可以讓 AI 白話解說（全頁重點、逐段解說、圖片解析），也可以逐字朗讀原文。原網頁是主角：TeachMe 平常只是頁面角落的一條小播放列，唸到哪一段，原文就亮哪一段（段落淡色＋目前這一小句明顯）；需要詳細設定時才展開成側邊欄（推開原頁，不蓋住內容）。空白鍵暫停、點原文跳過去，隨時提問（打字或用講的）。

舊的 Electron 桌面版保留在 tag `desktop-v0`（`src/` 目錄，之後擴充追上就刪）。

## 在 Chrome 裝起來（載入未封裝項目）

```bash
npm install
npm run ext:build
```

1. Chrome 網址列打 `chrome://extensions`
2. 右上角打開「開發人員模式」
3. 按「載入未封裝項目」，選這個專案裡的 `dist` 資料夾
4. 工具列的拼圖圖示裡把 TeachMe 釘選起來；點它（或按 `Alt+T`）頁面右下角就會出現 TeachMe 小播放列，再按一次收起

改了程式碼要重新 `npm run ext:build`，再到 `chrome://extensions` 按 TeachMe 的重新載入，已經開著的分頁要重新整理。

## 怎麼用

1. 打開一篇文章，點 TeachMe 圖示 → 頁面右下角出現小播放列（可以拖到別的位置，捲動閱讀時會變淡）
2. **原文朗讀**：直接按 ▶，不用 AI、不用金鑰
3. **白話解說**：小播放列切到「解說」，按「開始解讀」（滑鼠移上去會顯示字數和大約費用）或直接按 ▶（還沒解讀時 ▶ 會先開始解讀，第一段回來就自動唸；滑鼠移到 ▶ 上會說明原因）。AI 只有這樣才會被呼叫；換頁、重新整理都不會。解讀過的頁面下次直接讀本機的。只做了全頁重點時，▶ 唸重點。段落的補充會在原網頁那段下面跳出小泡泡
4. 按 ⇤ 展開側邊欄：解讀範圍（全頁重點／逐段解說／圖片解析／只解讀選取的部分）、全頁重點、圖片解析、AI 設定、聲音和風格。側邊欄預設推開原頁（不超過視窗 30%），也可以切成「浮動」；左邊緣可以拖拉寬度；按 ⇥ 收回小播放列，播放不會中斷
5. 空白鍵暫停／繼續（網頁上、播放列上都可以），點原文的段落從那裡開始唸（連結照常可以點；按住 Alt 點連結才跳過去唸）
6. 提問：按小播放列的 💬 或在網頁上按 `/`，播放列直接變成輸入框（Enter 送出、Esc 返回），🎤 可以用講的（第一次會開一個分頁請你允許麥克風，之後所有網站都不用再問）。回答會唸出來，文字顯示在播放列上方（最多 3 行），唸完接著播
7. 側邊欄的播放設定：速度、聲音（簡體配簡體聲音、繁體配台灣聲音，或簡體轉繁體再唸）、音量、高亮單位（段落／標點分句／逐字）、講解風格、詳細程度、暫停鍵、要不要在側邊欄顯示字幕

不能放 TeachMe 的頁面（chrome://、新分頁、Chrome 線上應用程式商店、Chrome 內建的 PDF 檢視器）：點圖示會跳出說明。PDF：點圖示選「用 TeachMe 開啟」（或在 PDF 連結上按右鍵）。本機的 PDF、Word（.docx）：在工具列圖示上按右鍵 →「TeachMe：開啟本機 PDF／Word 檔」，把檔案拖進去。PPT 之後支援（可以先另存成 PDF）。

## AI 來源

側邊欄右上角齒輪 →「AI 設定」。金鑰存在這個 Chrome 的本機儲存（`chrome.storage.local`，不會同步到雲端），只在呼叫 AI 時送給那一家的服務；講稿快取存在 IndexedDB。

## 選 AI 來源

「寫講稿」和「回答提問」可以各自選來源和模型：

| 來源 | 金鑰 | 備註 |
|---|---|---|
| Claude（Anthropic） | `sk-ant-…` | 預設：講稿 claude-sonnet-5-5、提問 claude-haiku-5-5 |
| OpenAI | `sk-…` | 按「抓模型清單」列出你的帳號能用的模型 |
| Google Gemini | `AIza…` | 免費額度的內容 Google 可能拿去改進模型，機密文件別用 |
| OpenAI 相容 | 可留空 | Ollama、LM Studio（本機免費），或 OpenRouter、Groq 等 |

改完按「測試連線」確認。換講稿的來源、模型、講解風格或詳細程度，會另外產生一份講稿（舊的留著，換回來不用重做）。

## 完全免費用法（本機 Ollama）

不用金鑰、不花錢，文件也不會離開你的電腦。品質和速度比雲端模型差一些。

1. 到 [ollama.com](https://ollama.com) 下載安裝 Ollama，打開它（選單列會出現羊駝圖示）
2. 下載中文模型（16 GB 的 Mac 用 7B 左右剛好）：

   ```bash
   ollama pull qwen2.5:7b
   ```

3. 想讓它看圖講解，再下載能看圖的模型：

   ```bash
   ollama pull qwen2.5vl:7b
   ```

4. 讓 Ollama 接受擴充的連線（不設會被拒絕，畫面會提示）：

   ```bash
   launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
   ```

   設好之後結束 Ollama 再重新打開（選單列羊駝圖示 → Quit Ollama）。
5. 側邊欄齒輪 →「寫講稿」選「OpenAI 相容」→ 網址點「Ollama」→ 按「抓模型清單」→ 選 `qwen2.5vl:7b`（會看圖）或 `qwen2.5:7b`（只講文字）→「測試連線」
6. 「回答提問」也選「OpenAI 相容」、模型 `qwen2.5:7b`

模型不能看圖時，畫面會提示並略過圖片。到 [ollama.com/library](https://ollama.com/library) 搜尋 qwen，可能有更新的版本。

## 測試（開發用）

在擴充的任一頁面（例如對側邊欄按右鍵 → 檢查）的 DevTools console 執行，就能不用金鑰測試：

```js
chrome.storage.local.set({ fakeLlm: true })          // 不呼叫 AI，用假資料
chrome.storage.local.set({ devNoWordEvents: true })  // 把聲音當成沒有逐字事件，測試時間推算的字幕對位
```

`npm run ext:typecheck` 型別檢查。

## 桌面版（舊）

```bash
npm run dev
```

Electron 桌面版的說明見 tag `desktop-v0` 的 README。
