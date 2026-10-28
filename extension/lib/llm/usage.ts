// 實際用掉的 token（每個模型累計），存在 chrome.storage.local 的 teachme.usage。側邊欄和測試報告讀這裡。
export interface ModelUsage {
  calls: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export const USAGE_KEY = 'teachme.usage'
/** 最近幾次呼叫的明細（校正費用估算用） */
export const USAGE_LOG_KEY = 'teachme.usageLog'
const LOG_MAX = 50

let queue = Promise.resolve()

export function recordUsage(model: string, u: Partial<Omit<ModelUsage, 'calls'>>, task = ''): void {
  // 串起來寫，同時回來的呼叫才不會互相蓋掉
  queue = queue.then(async () => {
    const all = ((await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY] ?? {}) as Record<string, ModelUsage>
    const m = all[model] ?? { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    m.calls++
    m.input += u.input ?? 0
    m.output += u.output ?? 0
    m.cacheRead += u.cacheRead ?? 0
    m.cacheWrite += u.cacheWrite ?? 0
    all[model] = m
    const log = ((await chrome.storage.local.get(USAGE_LOG_KEY))[USAGE_LOG_KEY] ?? []) as unknown[]
    log.push({ at: new Date().toISOString(), model, task, ...u })
    await chrome.storage.local.set({ [USAGE_KEY]: all, [USAGE_LOG_KEY]: log.slice(-LOG_MAX) })
  }).catch(() => {})
}
