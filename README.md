# TeachMe

把很長的文件變成「老師在上課」：AI 用語音講解，原文講到哪段就亮哪段，圖片和圖表也會講，還會補充知識；隨時可以暫停、打字提問。

支援 PDF 和網址（macOS）。網頁保留原網站的樣式，直接在原頁面上高亮。

## 跑起來

```bash
npm install
npm run dev
```

需要 Node 22 以上。

## 選 AI 來源

App 右上角齒輪 →「AI 設定」。「寫講稿」和「回答提問」可以各自選來源和模型：

| 來源 | 金鑰 | 備註 |
|---|---|---|
| Claude（Anthropic） | `sk-ant-…` | 預設：講稿 claude-sonnet-5-5、提問 claude-haiku-5-5 |
| OpenAI | `sk-…` | 按「抓模型清單」列出你的帳號能用的模型 |
| Google Gemini | `AIza…` | 免費額度的內容 Google 可能拿去改進模型，機密文件別用 |
| OpenAI 相容 | 可留空 | Ollama、LM Studio（本機免費），或 OpenRouter、Groq 等 |

金鑰用 macOS 鑰匙圈加密存在 `~/Library/Application Support/teachme/settings.json`，不會寫進程式碼，也不會進 git。也可以用環境變數：`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`（App 設定裡的優先）。

改完按「測試連線」確認。換講稿的來源、模型或語氣，會另外產生一份講稿（舊的留著，換回來不用重做）。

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

4. App 齒輪 →「寫講稿」選「OpenAI 相容」→ 網址點「Ollama」→ 按「抓模型清單」→ 選 `qwen2.5vl:7b`（會看圖）或 `qwen2.5:7b`（只講文字）→「測試連線」
5. 「回答提問」也選「OpenAI 相容」、模型 `qwen2.5:7b`

模型不能看圖時，App 會提示並略過圖片，只講文字。到 [ollama.com/library](https://ollama.com/library) 搜尋 qwen，可能有更新的版本。

## 怎麼用

1. 把 PDF 拖進視窗、點「把 PDF 拖到這裡」選檔，或貼網址按「開啟」
2. 網頁要登入的話，直接在 App 裡的網頁登入（cookie 會保留），登入後會自動重抓正文；內容沒抓對可以按標題旁的重抓
3. 按播放列的 ▶ 開始上課：第一批講稿好了就會開始講，後面邊講邊產生
4. 空白鍵暫停／繼續，←／→ 上一段／下一段，拖進度條跳段；PDF 可以點原文某段直接跳過去
5. 按「提問」或 `/` 打字提問，答案會唸出來，唸完接著上課
6. 播放列右邊可以調速度（0.5–2 倍）、聲音、音量和講課語氣（輕鬆聊天／標準老師／精簡重點／深入詳解）

講稿存在 `~/Library/Application Support/teachme/lectures/`，同一份檔案、同一個網址第二次打開不會再呼叫 AI（網頁內容改過才會重新產生）。

## 沒有金鑰也能試

```bash
TEACHME_FAKE_LLM=1 npm run dev
```

測試模式不呼叫任何 AI：講稿和回答是假資料，用來試高亮、捲動、語音和按鈕，畫面上會標「測試模式」。假講稿不會被正常模式拿去用。

## 聲音

用 macOS 內建語音。找不到中文聲音的話：系統設定 → 輔助使用 → 朗讀內容 → 系統聲音 → 下載「中文（台灣）」。

## 其他指令

```bash
npm run typecheck   # 型別檢查
npm run build       # 打包到 out/
```
