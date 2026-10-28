// 切句和文字處理。兩種單位分開：
// - 標點分句（clause）：逗號、頓號也切，只用來畫高亮
// - 唸的單位（utterance）：整句（到。！？為止）才送進語音，否則每個逗號都會多一次停頓、聽起來像斷字
// 所有處理都不改變字數，位置才能對回原頁面。
import type { Clause } from './types'

export interface Range {
  start: number
  end: number
}

const CLAUSE_END = /[，。！？；：、…,!?;:]/
const SENTENCE_END = /[。！？!?；;…]/
const CLOSERS = '」』）)"\'”’】》'
/** 句子太長時才在逗號處切開（語音引擎唸太長的句子可能被截斷） */
const MAX_UTTERANCE = 140

/** 英文句點：後面是空白或結尾才算句尾（避免切到 3.5、e.g.、www.x.com） */
function isPeriodEnd(text: string, i: number): boolean {
  if (text[i] !== '.') return false
  const next = text[i + 1]
  const prev = text[i - 1] ?? ''
  if (next !== undefined && next !== ' ' && next !== '\n') return false
  return /[a-zA-Z)\]"'”’]/.test(prev) && !/\b(e\.g|i\.e|etc|vs|Mr|Dr|No)$/i.test(text.slice(Math.max(0, i - 4), i))
}

/** 從 i 往後吃掉連續的句尾符號和右括號、右引號 */
function endAfter(text: string, i: number, re: RegExp): number {
  let j = i + 1
  while (j < text.length && (re.test(text[j]) || text[j] === '.')) j++
  while (j < text.length && CLOSERS.includes(text[j])) j++
  return j
}

function split(text: string, isEnd: (i: number) => boolean, re: RegExp): Range[] {
  const out: Range[] = []
  let start = 0
  const push = (end: number) => {
    if (text.slice(start, end).trim()) out.push({ start, end })
    start = end
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      push(i)
      start = i + 1
    } else if (isEnd(i)) {
      const j = endAfter(text, i, re)
      push(j)
      i = j - 1
    }
  }
  push(text.length)
  return out
}

/** 標點分句：給高亮用 */
export function clausesOf(text: string, segId: string): Clause[] {
  return split(text, (i) => CLAUSE_END.test(text[i]) || isPeriodEnd(text, i), CLAUSE_END).map((r, n) => ({
    id: `${segId}.c${n + 1}`,
    ...r
  }))
}

/** 唸的單位：整句；太長才在逗號類標點切（絕不在字中間切） */
export function utterancesOf(text: string): Range[] {
  const out: Range[] = []
  for (const s of split(text, (i) => SENTENCE_END.test(text[i]) || isPeriodEnd(text, i), SENTENCE_END)) {
    if (s.end - s.start <= MAX_UTTERANCE) {
      out.push(s)
      continue
    }
    let start = s.start
    while (s.end - start > MAX_UTTERANCE) {
      let cut = -1
      for (let i = Math.min(s.end - 1, start + MAX_UTTERANCE); i > start + 20; i--) {
        if (CLAUSE_END.test(text[i])) {
          cut = i + 1
          break
        }
      }
      if (cut < 0) break // 找不到標點：整句送出，不硬切
      out.push({ start, end: cut })
      start = cut
    }
    out.push({ start, end: s.end })
  }
  return out
}

/** 網址、Markdown 符號換成空白（字數不變，高亮位置才對得上）：語音遇到空白只是停一下 */
export function speakable(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+/g, (m) => ' '.repeat(m.length))
    .replace(/[`*_#>|]/g, ' ')
}
