/**
 * PDF 常把中文字存成「康熙部首」（U+2F00–U+2FDF，例如 ⼯ ⾸ ⽔）或相容表意字（U+F900–U+FAFF），
 * 看起來一樣，但 macOS 語音會直接跳過這些字（實測「⼯研院」只唸出「研院」）。
 * 換成一般的字；每個字一對一替換，字串長度和位置都不變（字幕高亮靠位置）。
 */
export function fixCjkChars(s: string): string {
  return s.replace(/[⺀-⻿⼀-⿟豈-﫿]/g, (c) => {
    const n = c.normalize('NFKC')
    return n.length === c.length ? n : c
  })
}
