// macOS 內建語音（Web Speech API）。一次只唸一句：暫停＝取消目前這句，繼續＝從這句開頭重唸，
// 比 speechSynthesis.pause() 穩定，也避開長句會被 Chromium 中途切斷的問題。

export type SpeakResult = 'end' | 'cancel'

export class Speaker {
  voice: SpeechSynthesisVoice | null = null
  rate = 1
  private token = 0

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
  speak(text: string, onBoundary?: (index: number, length: number) => void): Promise<SpeakResult> {
    this.cancel()
    const my = ++this.token
    return new Promise((resolve) => {
      if (!text.trim()) return resolve('end')
      const u = new SpeechSynthesisUtterance(text)
      if (this.voice) u.voice = this.voice
      u.lang = this.voice?.lang ?? 'zh-TW'
      u.rate = this.rate
      u.onboundary = (e) => {
        if (my === this.token) onBoundary?.(e.charIndex, e.charLength || 1)
      }
      u.onend = () => resolve(my === this.token ? 'end' : 'cancel')
      u.onerror = () => resolve(my === this.token ? 'end' : 'cancel')
      speechSynthesis.speak(u)
    })
  }

  cancel(): void {
    this.token++
    speechSynthesis.cancel()
  }
}

/** 依句尾標點切句，保留每句在原字串的位置（字幕要用） */
export function splitSentences(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  const re = /[^。！？!?；;\n]+[。！？!?；;]*[」』）)"']*|\n+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (!m[0].trim()) continue
    out.push({ start: m.index, end: m.index + m[0].length })
  }
  if (!out.length && text.trim()) out.push({ start: 0, end: text.length })
  return out
}
