# TeachMe — AI session 入口

把長文件變成「老師上課」：語音講解、原文同步高亮、補充知識、隨時暫停提問。使用者只看繁體中文（台灣用語），有 ADHD：回覆短、第一行寫動作、多步驟編號。

## 架構（Electron + electron-vite + React + TypeScript）

| 路徑 | 內容 |
|---|---|
| `src/main/index.ts` | 視窗、IPC、分批產生講稿（每批存檔並推進度給畫面，中斷後再開會接著產生） |
| `src/main/claude.ts` | Claude 呼叫：講稿 `claude-sonnet-5-5`（結構化輸出 `{items:[{sourceId,script,extra}]}`，約 6000 字一批）、提問 `claude-haiku-5-5` |
| `src/main/web.ts` | 網頁來源：主視窗上疊 `WebContentsView`（cookie 分區 `persist:teachme-web`、Chrome UA、沙盒），處理載入／SPA 換頁（pushState、hash 路由）／載入失敗／HTTP ≥400，叫 preload 抽正文 |
| `src/preload/web.ts` | 注入網頁的腳本（隔離環境）：等 DOM 安靜 → Readability 抽正文 → 用文字對回原頁節點（`data-teachme-seg`）→ 高亮只用背景色和 box-shadow（不動排版），`scrollIntoView` 置中 |
| `src/main/store.ts` | 講稿快取 `userData/lectures/<docKey>.json`；金鑰 `userData/settings.json`（safeStorage 加密），沒有就讀 `ANTHROPIC_API_KEY` |
| `src/preload/index.ts` | `window.teachme` API（型別在 `src/shared/types.ts`） |
| `src/renderer/src/sources/` | **來源介面 `LessonSource`**（segments、highlight、fingerprint）。`PdfSource`：pdf.js 畫 canvas + 文字層，`pdfSegments.ts` 依座標切段。`WebSource`：轉呼叫給 `window.teachme.web` |
| `src/renderer/src/engine/` | `LessonPlayer`：一句一句唸、高亮、暫停／上下段／提問；`speech.ts`：Web Speech API（zh-TW，`boundary` 事件做逐字字幕） |
| `scripts/copy-pdfjs-assets.mjs` | dev/build 前把 pdf.js 的 cmaps、standard_fonts 複製到 `src/renderer/public/pdfjs`（git 忽略） |

快取 key：PDF `pdf-<檔案 sha256>-s<SEGMENTER_VERSION>`；網頁 `web-<網址 sha256>-s<WEB_SEGMENTER_VERSION>`（網址用 `shared/url.ts` 的 `pageKey`：去掉 #錨點、保留 #/ 路由），另存段落 `fingerprint`，網頁內容改了就重新產生。切段規則改了就把版本號加一。

測試：`TEACHME_FAKE_LLM=1 npm run dev` 不呼叫 API（假講稿 model 記成 `fake`，正常模式不讀）。加 `-- --remote-debugging-port=9333` 可以用 CDP 驅動 App 和網頁 view。

## 規則

- 金鑰不能寫死、不能 commit；`.env` 已忽略。
- 本機 `old-local-master`、`old-local-origin` 分支是舊書店系統紀錄，不要刪、不要推；GitHub 上的 `master` 分支不要動。
- 主程序和 preload 改了要重開 `npm run dev`（沒開 `--watch`），畫面有 HMR。
- 原生的網頁 view 會蓋住畫面上的東西：開對話框或錯誤畫面時要 `web.setVisible(false)`（`App.tsx` 的 `webVisible`）。

## 下一步

1. 用真的金鑰跑一份長 PDF 和一個長網頁，調講稿提示詞和每批字數（`claude.ts`）
2. 網頁雜訊：字數統計、「圖像來源」、發布日期這類目前靠 Claude 略過，可以在 preload 先濾掉
3. PPT／Word：LibreOffice（`soffice --headless --convert-to pdf`）轉 PDF 後交給 `PdfSource`
4. 語音提問（whisper.cpp）、雲端語音
5. 多欄排版、表格的切段品質；打包（electron-builder）
