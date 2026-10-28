// 簡體／繁體：判斷一段文字是哪一種，以及簡體轉繁體（字數不變，高亮位置才不會亂）。
// 字典很大，只在面板裡用，不要被內容腳本引用。
import * as OpenCC from 'opencc-js'

const s2tConv = OpenCC.Converter({ from: 'cn', to: 'tw' })
const t2sConv = OpenCC.Converter({ from: 'tw', to: 'cn' })

/** 這段是簡體、繁體，還是看不出來（沒有中文或兩邊都一樣） */
export function scriptOf(text: string): 'hans' | 'hant' | 'none' {
  let simp = 0
  let trad = 0
  for (const c of text.slice(0, 400)) {
    if (!/[\u4e00-\u9fff]/.test(c)) continue
    if (s2tConv(c) !== c) simp++
    else if (t2sConv(c) !== c) trad++
  }
  if (simp === 0 && trad === 0) return 'none'
  return simp > trad ? 'hans' : 'hant'
}

/** 簡體轉繁體，字數不變（整句轉換長度不同時，退回一個字一個字轉） */
export function toTraditional(text: string): string {
  const whole = s2tConv(text)
  if (whole.length === text.length) return whole
  return [...text]
    .map((c) => {
      const t = s2tConv(c)
      return t.length === c.length ? t : c
    })
    .join('')
}
