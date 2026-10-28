// macOS 內建語音（Web Speech API）。一次只唸一句：暫停＝取消目前這句，繼續＝從這句開頭重唸，
// 比 speechSynthesis.pause() 穩定，也避開長句會被 Chromium 中途切斷的問題。

import { fixCjkChars } from '@shared/text'

export type SpeakResult = 'end' | 'cancel'

export class Speaker {
  voice: SpeechSynthesisVoice | null = null
  rate = 1
  volume = 1
  private token = 0
  /** 目前這句：留著參考，避免還在唸就被回收（Chromium 會因此提早觸發 end） */
  private current: SpeechSynthesisUtterance | null = null

  static voices(): SpeechSynthesisVoice[] {
    return speechSynthesis.getVoices()
  }

  /** 中文（台灣優先）的聲音清單 */
  static chineseVoices(): SpeechSynthesisVoice[] {
    const all = Speaker.voices().filter((v) => /^zh/i.test(v.lang))
    const rank = (v: SpeechSynthesisVoice) => (/zh[-_]TW/i.test(v.lang) ? 0 : /zh[-_]HK/i.test(v.lang) ? 2 : 1)
    return all.sort((a, b) => rank(a) - rank(b))
  }

  static whenVoicesReady(): Promise<void> {
    if (speechSynthesis.getVoices().length) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => {
        speechSynthesis.removeEventListener('voiceschanged', done)
        resolve()
      }
      speechSynthesis.addEventListener('voiceschanged', done)
      setTimeout(done, 2000)
    })
  }

  /** 唸一句；onBoundary(charIndex, charLength) 用來做逐字字幕 */
  async speak(text: string, onBoundary?: (index: number, length: number) => void): Promise<SpeakResult> {
    // 只有真的在唸才取消：cancel 是非同步的，沒必要時呼叫會把緊接著的下一句一起吃掉
    if (speechSynthesis.speaking || speechSynthesis.pending) this.cancel()
    const my = ++this.token
    const say = fixCjkChars(text)
    if (!say.trim()) return 'end'
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await this.speakOnce(say, my, onBoundary)
      if (r !== 'retry') return r
      if (my !== this.token) return 'cancel'
    }
    return 'end'
  }

  private speakOnce(
    say: string,
    my: number,
    onBoundary?: (index: number, length: number) => void
  ): Promise<SpeakResult | 'retry'> {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(say)
      this.current = u
      if (this.voice) u.voice = this.voice
      u.lang = this.voice?.lang ?? 'zh-TW'
      u.rate = this.rate
      u.volume = this.volume
      let started = 0
      let boundaries = 0
      // macOS 的聲音常常只回報前幾個字的 boundary 就停了（實測 45 字的句子只回報 1 次）。
      // 字幕不能卡住：太久沒收到就照目前的說話速度往前推估
      let lastIdx = 0
      let lastAt = 0
      let reported = -1
      // 每秒幾個字：實測 1 倍速約 6 字（含標點）。開頭幾個字的 boundary 會偏快，只拿來微調 ±40%
      const baseCps = 6 * this.rate
      let cps = baseCps
      const report = (idx: number, len: number) => {
        if (my !== this.token || idx <= reported) return
        reported = idx
        onBoundary?.(idx, len)
      }
      const timer = setInterval(() => {
        if (!started || my !== this.token) return
        const now = performance.now()
        if (now - lastAt < 350) return
        const est = Math.floor(lastIdx + ((now - lastAt) / 1000) * cps)
        if (est < say.length - 1) report(est, 1)
      }, 120)
      u.onstart = () => {
        started = performance.now()
        lastAt = started
      }
      u.onboundary = (e) => {
        boundaries++
        const now = performance.now()
        if (e.charIndex > 8 && started) {
          const measured = (e.charIndex / (now - started)) * 1000
          cps = Math.min(baseCps * 1.4, Math.max(baseCps * 0.6, measured))
        }
        lastIdx = e.charIndex
        lastAt = now
        report(e.charIndex, e.charLength || 1)
      }
      const finish = (interrupted: boolean) => {
        clearInterval(timer)
        if (this.current === u) this.current = null
        if (my !== this.token) return resolve('cancel')
        // 還是目前這句，卻被中斷，或連一個字都沒唸就結束：被前一個 cancel 波及，重唸一次
        const tooShort = boundaries === 0 && (!started || performance.now() - started < 150) && say.trim().length > 1
        resolve(interrupted || tooShort ? 'retry' : 'end')
      }
      u.onend = () => finish(false)
      u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled')
      speechSynthesis.speak(u)
    })
  }

  cancel(): void {
    this.token++
    this.current = null
    speechSynthesis.cancel()
  }
}

const TERMINATORS = '。！？!?；;…'
const CLOSERS = '」』）)"\'”’】》'

/**
 * 依句尾標點切句，回傳每句在原字串的位置（字幕要用）。
 * 一個字一個字掃，保證所有句子接起來就是原文（只略過純空白），不會有字落在句子之外沒被唸到。
 */
export function splitSentences(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  let start = 0
  const push = (end: number) => {
    if (text.slice(start, end).trim()) out.push({ start, end })
    start = end
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\n') {
      push(i)
      start = i + 1
    } else if (TERMINATORS.includes(c)) {
      let j = i + 1
      while (j < text.length && TERMINATORS.includes(text[j])) j++
      while (j < text.length && CLOSERS.includes(text[j])) j++
      push(j)
      i = j - 1
    }
  }
  push(text.length)
  return out
}
