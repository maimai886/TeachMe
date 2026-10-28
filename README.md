# TeachMe

把很長的文件變成「老師在上課」：AI 用語音講解，原文講到哪段就亮哪段，還會補充知識；隨時可以暫停、打字提問。

支援 PDF 和網址（macOS）。網頁保留原網站的樣式，直接在原頁面上高亮。

## 跑起來

```bash
npm install
npm run dev
```

需要 Node 22 以上。

## 設定 Claude API 金鑰

二選一：

1. App 右上角「設定」→ 貼上金鑰 → 儲存（用 macOS 鑰匙圈加密，存在 `~/Library/Application Support/teachme/settings.json`）
2. 啟動前設環境變數：`ANTHROPIC_API_KEY=sk-ant-… npm run dev`

App 設定裡的金鑰優先。金鑰不會寫進程式碼，也不會進 git。

## 怎麼用

1. 把 PDF 拖進視窗、按「開啟 PDF」，或在上方貼網址按「開啟網址」
2. 網頁要登入的話，直接在 App 裡的網頁登入（cookie 會保留），登入後會自動重抓正文；內容沒抓對可以按「重抓」
3. 按「開始上課」：第一批講稿好了就會開始講，後面邊講邊產生
4. 空白鍵暫停／繼續，←／→ 上一段／下一段；PDF 可以點原文某段直接跳過去
5. 暫停時在下方輸入框打字提問，答案會唸出來，唸完接著上課

講稿存在 `~/Library/Application Support/teachme/lectures/`，同一份檔案、同一個網址第二次打開不會再呼叫 API（網頁內容改過才會重新產生）。

## 沒有金鑰也能試

```bash
TEACHME_FAKE_LLM=1 npm run dev
```

測試模式不呼叫 Claude：講稿和回答是假資料，用來試高亮、捲動、語音和按鈕。假講稿不會被正常模式拿去用。

## 聲音

用 macOS 內建語音。找不到中文聲音的話：系統設定 → 輔助使用 → 朗讀內容 → 系統聲音 → 下載「中文（台灣）」。

## 其他指令

```bash
npm run typecheck   # 型別檢查
npm run build       # 打包到 out/
```
