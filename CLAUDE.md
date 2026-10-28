# TeachMe — AI session 入口

把長文件或網頁用語音講出來：白話解說（AI）或原文朗讀、原文同步高亮、隨時暫停提問。不要預設任何人設（「老師」只是其中一個講解風格），介面文字一律中性。使用者只看繁體中文（台灣用語），有 ADHD：回覆短、第一行寫動作、多步驟編號。

## 架構（Electron + electron-vite + React + TypeScript）

| 路徑 | 內容 |
|---|---|
| `src/main/index.ts` | 視窗、IPC、分批產生講稿（每批存檔並推進度給畫面，中斷後再開會接著產生） |
| `src/shared/styles.ts` | **講解風格（資料）**：id、名稱、說明、prompt 片段；新增風格只改這裡。詳細程度、模式（explain／original）、`optionsVariant`（快取 key） |
| `src/renderer/src/engine/original.ts` | 原文朗讀：挑要唸的段落（略過頁碼、重複的頁首頁尾、字數統計、程式碼、表格、圖）、拿掉網址，不呼叫 AI |
| `src/main/lecture.ts` | 講稿和提問的提示詞與流程（共同規則不帶人設，口吻只從風格加入）：結構化輸出 `{items:[{sourceId,script,extra}]}`、約 6000 字一批（一張圖算 1500 字，每批最多 6 張）、語氣說明放在使用者訊息（系統提示可快取）、測試模式假講稿 |
| `src/main/llm/` | **AI 來源抽象**：`anthropic.ts`、`openai.ts`（OpenAI 和相容服務；不支援 json_schema 就退回 json_object、純文字）、`gemini.ts`（responseJsonSchema）。`index.ts`：`runJson`（不能看圖就拿掉圖重試並回報、JSON 壞了重試一次）、`runText`、`friendlyError`（金鑰錯／額度／連不上 Ollama…）、`testTask`、`listModels`（Ollama 讀 `/api/tags`） |
| `src/main/images.ts` | 送給 AI 的圖：PDF 頁面由畫面畫好；網頁圖片用網頁的 cookie 分區下載、縮到長邊 1568 px 轉 JPEG（WebP／GIF 解不開就原檔送），每份文件最多 30 張 |
| `src/main/web.ts` | 網頁來源：主視窗上疊 `WebContentsView`（cookie 分區 `persist:teachme-web`、Chrome UA、沙盒），處理載入／SPA 換頁（pushState、hash 路由）／載入失敗／HTTP ≥400，叫 preload 抽正文 |
| `src/preload/web.ts` | 注入網頁的腳本（隔離環境）：等 DOM 安靜 → Readability 抽正文 → 用文字對回原頁節點（`data-teachme-seg`）→ 高亮只用背景色和 box-shadow（不動排版），`scrollIntoView` 置中 |
| `src/main/store.ts` | 講稿快取 `userData/lectures/<docKey>--<variant>.json`；`userData/settings.json`：講稿／提問各自的來源和模型、相容服務網址、各家金鑰（safeStorage 加密；沒有就讀 `ANTHROPIC_API_KEY`／`OPENAI_API_KEY`／`GEMINI_API_KEY`） |
| `src/preload/index.ts` | `window.teachme` API（型別在 `src/shared/types.ts`） |
| `src/renderer/src/sources/` | **來源介面 `LessonSource`**（segments、highlight、fingerprint、loadImages）。`PdfSource`：pdf.js 畫 canvas + 文字層、隨閱讀區寬度重排，`pdfSegments.ts` 依座標切段，`pdfFigures.ts` 從繪圖指令找圖片和向量圖表（圖裡的字併進圖）。`WebSource`：轉呼叫給 `window.teachme.web` |
| `src/renderer/src/engine/` | `LessonPlayer`：一句一句唸、高亮、暫停／上下段／跳段／提問；`speech.ts`：Web Speech API（只在真的在唸時 cancel、被波及會重唸、切句保證涵蓋全文）；`prefs.ts`：速度、聲音、音量、語氣 |
| `src/renderer/src/components/` | `StartScreen`（入口）、`PlayerBar`＋`PlaybackSettings`（播放列）、`LessonPanel`（卡片）、`AskBox`、`Settings`（AI 設定） |
| `src/shared/text.ts` | `fixCjkChars`：PDF 的康熙部首字（⼯⾸⽔）換成一般字，macOS 語音才不會跳過 |
| `scripts/copy-pdfjs-assets.mjs` | dev/build 前把 pdf.js 的 cmaps、standard_fonts 複製到 `src/renderer/public/pdfjs`（git 忽略） |

快取 key：文件 `pdf-<檔案 sha256>-s<SEGMENTER_VERSION>` 或 `web-<網址 sha256>-s<WEB_SEGMENTER_VERSION>`（`shared/url.ts` 的 `pageKey`：去掉 #錨點、保留 #/ 路由），加上變體 `optionsVariant`（模式、風格、詳細程度）＋`<來源>-<模型>`（逐字朗讀不需要）；網頁另存段落 `fingerprint`，內容改了就重新產生。切段規則改了就把版本號加一。

測試：
- `TEACHME_FAKE_LLM=1 npm run dev` 不呼叫任何 AI（假講稿 model 記成 `fake`，正常模式不讀；假講稿會說出它收到的圖片尺寸）。沒有金鑰時**絕不**默默產生假講稿：畫面改用原文朗讀並標示「未設定 AI」。
- macOS 的語音只回報每句前幾個字的 boundary，不能拿 boundary 判斷有沒有漏唸；要比對就用 `say -v Meijia -o x.aiff` 的長度。字幕在 boundary 停了之後依說話速度推估（`speech.ts`）。
- 加 `-- --remote-debugging-port=9333` 可以用 CDP 驅動 App 和網頁 view。
- 多家 AI 的路徑可以用假伺服器測：`TEACHME_OPENAI_BASE_URL`、`TEACHME_GEMINI_BASE_URL` 把 OpenAI／Gemini 指到本機；相容服務直接在設定裡填網址。

## 規則

- 金鑰不能寫死、不能 commit；`.env` 已忽略。
- 本機 `old-local-master`、`old-local-origin` 分支是舊書店系統紀錄，不要刪、不要推；GitHub 上的 `master` 分支不要動。
- 主程序和 preload 改了要重開 `npm run dev`（沒開 `--watch`），畫面有 HMR。
- 原生的網頁 view 會蓋住畫面上的東西：開對話框或錯誤畫面時要 `web.setVisible(false)`（`App.tsx` 的 `webVisible`）。

## 下一步

1. 用真的金鑰（或本機 Ollama）跑一份長 PDF 和一個長網頁，調講稿提示詞和每批字數（`lecture.ts`）
2. 網頁雜訊：字數統計、「圖像來源」、發布日期這類目前靠 Claude 略過，可以在 preload 先濾掉
3. PPT／Word：LibreOffice（`soffice --headless --convert-to pdf`）轉 PDF 後交給 `PdfSource`
4. 語音提問（whisper.cpp）、雲端語音
5. 多欄排版、表格的切段品質；打包（electron-builder）
