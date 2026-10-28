// 擴充重新載入或更新後，已經開著的分頁上還留著舊的內容腳本和 TeachMe iframe：
// 它們再碰 chrome.runtime／storage 會丟出「Extension context invalidated」（同步丟出，不是 rejected promise）。
// 所有呼叫都先檢查、再 catch；偵測到就安靜地收掉舊的介面，提示重新整理。

export function extAlive(): boolean {
  try {
    return !!chrome.runtime?.id
  } catch {
    return false
  }
}

export const isInvalidated = (e: unknown): boolean => /Extension context invalidated/i.test(String((e as Error)?.message ?? e))

/** chrome.runtime.sendMessage，失效時回 undefined，不丟錯 */
export function safeSend<T = unknown>(msg: unknown): Promise<T | undefined> {
  if (!extAlive()) return Promise.resolve(undefined)
  try {
    return (chrome.runtime.sendMessage(msg) as Promise<T>).catch(() => undefined)
  } catch {
    return Promise.resolve(undefined)
  }
}

/** 每隔一下檢查擴充還在不在；不在了就呼叫 onDead 一次 */
export function watchAlive(onDead: () => void, ms = 1500): void {
  const t = setInterval(() => {
    if (extAlive()) return
    clearInterval(t)
    onDead()
  }, ms)
}

/** 舊 iframe 請頁面重新整理（iframe 不能直接重新整理別的網域的上層頁面，由內容腳本代做） */
export const RELOAD_MSG = 'teachme:reload'
