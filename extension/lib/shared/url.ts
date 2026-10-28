/**
 * 一篇文章的網址：去掉一般的 #錨點，但保留 hash 路由（#/…、#!…，docsify、舊式 SPA 用 hash 換頁）。
 * 換頁判斷和講稿快取的 key 都用這個。
 */
export function pageKey(url: string): string {
  const i = url.indexOf('#')
  if (i < 0) return url
  const hash = url.slice(i)
  return /^#!?\//.test(hash) || hash.startsWith('#!') ? url : url.slice(0, i)
}
