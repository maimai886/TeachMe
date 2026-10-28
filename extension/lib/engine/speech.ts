// 語音：用 chrome.tts（列得出 Google 線上聲音和 macOS 本機聲音）。一次只唸一句。
// 字幕對位分兩層：
// 1. 聲音有 word 事件（多數本機聲音）：用事件精準對齊
// 2. 沒有 word 事件（Google 線上聲音）：用時間推算。每個字有權重（中日韓字 1、英文依音節、標點停頓），
//    依「每秒幾個權重單位 × 速度」前進；每句開始時強制對齊句首、結束時用實際時間校正速率（指數平均），
//    誤差不會累積。第一次用某個聲音先用一句不出聲的校正句量速率，存起來。
// 雲端語音（Azure 等）之後加：實作同一個 Speaker 介面即可。

export interface Voice {
  name: string
  lang: string
  remote: boolean
  /** 有 word 事件，可以精準逐字 */
  wordEvents: boolean
}

export type SpeakResult = 'end' | 'cancel'

export interface SpeakOptions {
  voice: Voice | null
  rate: number
  volume: number
  /** 目前唸到第幾個字（相對這句的開頭） */
  onProgress?: (index: number, length: number) => void
  onStart?: () => void
}

const CJK = /[⺀-鿿豈-﫿぀-ヿ]/
const PAUSE_LONG = /[。！？!?；;…]/
const PAUSE_SHORT = /[，、：,:]/

/** 每個字唸起來大約多長（中日韓字 = 1） */
export function weightsOf(text: string): number[] {
  const w = new Array<number>(text.length).fill(0)
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (CJK.test(c)) w[i] = 1
    else if (PAUSE_LONG.test(c)) w[i] = 2.5
    else if (PAUSE_SHORT.test(c)) w[i] = 1.5
    else if (/[0-9]/.test(c)) w[i] = 0.9 // 數字一個一個唸（例如 1976 唸成「一九七六」或「一千九百…」）
    else if (/[a-zA-Z]/.test(c)) {
      // 英文單字：大約一個母音群一個音節，一個音節 0.7
      let j = i
      while (j < text.length && /[a-zA-Z']/.test(text[j])) j++
      const word = text.slice(i, j)
      const syllables = Math.max(1, (word.toLowerCase().match(/[aeiouy]+/g) ?? []).length - (/e$/i.test(word) && word.length > 3 ? 1 : 0))
      const per = (syllables * 0.7) / word.length
      for (let k = i; k < j; k++) w[k] = per
      i = j - 1
    } else if (/\s/.test(c)) w[i] = 0
    else w[i] = 0.5
  }
  return w
}

const RATE_KEY = 'teachme.voiceRates'
/** 每個聲音在 1 倍速時每秒唸幾個權重單位（自我校正後的值） */
const rates = new Map<string, number>()
const DEFAULT_UPS = 4.2

async function loadRates(): Promise<void> {
  const v = (await chrome.storage.local.get(RATE_KEY))[RATE_KEY] as Record<string, number> | undefined
  for (const [k, r] of Object.entries(v ?? {})) rates.set(k, r)
}
const ratesReady = loadRates()
/** 開發測試用：當作聲音沒有 word 事件（用本機聲音測試時間推算） */
let ignoreWordEvents = false
void chrome.storage.local.get('devNoWordEvents').then((v) => (ignoreWordEvents = !!v.devNoWordEvents))
let saveTimer = 0
function saveRates(): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void chrome.storage.local.set({ [RATE_KEY]: Object.fromEntries(rates) }), 1000) as unknown as number
}

export class Speaker {
  private token = 0

  static async voices(): Promise<Voice[]> {
    // 面板剛打開時 getVoices 可能回傳空的清單：等一下再問
    let list: chrome.tts.TtsVoice[] = []
    for (let i = 0; i < 15 && !list.length; i++) {
      list = await new Promise<chrome.tts.TtsVoice[]>((r) => chrome.tts.getVoices(r))
      if (!list.length) await new Promise((r) => setTimeout(r, 200))
    }
    return list
      .filter((v) => v.voiceName && /^(zh|cmn|yue)/i.test(v.lang ?? ''))
      .map((v) => ({
        name: v.voiceName!,
        lang: v.lang ?? 'zh-TW',
        remote: !!v.remote,
        wordEvents: !!v.eventTypes?.includes('word')
      }))
      .sort((a, b) => rank(a) - rank(b))
  }

  /** 這個聲音還沒量過速率：先唸一句不出聲的校正句 */
  async calibrate(voice: Voice | null): Promise<void> {
    await ratesReady
    if (!voice || (voice.wordEvents && !ignoreWordEvents) || rates.has(voice.name)) return
    await this.speak('這是一句用來量測說話速度的校正句，請稍候。', { voice, rate: 1, volume: 0 })
  }

  speak(text: string, o: SpeakOptions): Promise<SpeakResult> {
    const my = ++this.token
    if (!text.trim()) return Promise.resolve('end')
    return new Promise((resolve) => {
      const weights = weightsOf(text)
      const cum: number[] = []
      let acc = 0
      for (const w of weights) cum.push((acc += w))
      const total = acc || 1
      const key = o.voice?.name ?? 'default'
      let startedAt = 0
      let gotWord = false
      let reported = -1
      let timer = 0
      let settled = false

      const report = (i: number, len: number) => {
        if (my !== this.token || i <= reported || i >= text.length) return
        reported = i
        o.onProgress?.(i, len)
      }
      // 沒有 word 事件時，用時間推算目前唸到哪個字
      const tick = () => {
        if (!startedAt || gotWord || my !== this.token) return
        const ups = (rates.get(key) ?? DEFAULT_UPS) * o.rate
        const at = ((performance.now() - startedAt) / 1000) * ups
        let i = reported < 0 ? 0 : reported
        while (i < text.length - 1 && cum[i] < at) i++
        if (weights[i] > 0) report(i, 1)
      }
      const finish = (r: SpeakResult) => {
        if (settled) return
        settled = true
        clearInterval(timer)
        // 用實際花的時間校正這個聲音的速率（只在整句唸完、而且沒有 word 事件時）
        if (r === 'end' && startedAt && !gotWord && total >= 6) {
          const secs = (performance.now() - startedAt) / 1000
          const measured = total / secs / o.rate
          if (measured > 1 && measured < 20) {
            const prev = rates.get(key)
            rates.set(key, prev ? prev * 0.7 + measured * 0.3 : measured)
            saveRates()
          }
        }
        resolve(my === this.token ? r : 'cancel')
      }

      chrome.tts.speak(text, {
        voiceName: o.voice?.name,
        lang: o.voice?.lang ?? 'zh-TW',
        rate: o.rate,
        volume: o.volume,
        enqueue: false,
        onEvent: (e) => {
          if (my !== this.token) {
            if (e.type === 'end' || e.type === 'interrupted' || e.type === 'cancelled' || e.type === 'error') finish('cancel')
            return
          }
          switch (e.type) {
            case 'start':
              startedAt = performance.now()
              report(0, 1) // 每句開始時對齊句首
              o.onStart?.()
              timer = setInterval(tick, 90) as unknown as number
              break
            case 'word':
              if (ignoreWordEvents) {
                // 測試時間推算的誤差：記下真正唸到的字和推算的字
                ;((globalThis as unknown as { __tmAlign?: unknown[] }).__tmAlign ??= []).push({ real: e.charIndex ?? 0, est: reported, len: text.length })
                break
              }
              gotWord = true
              report(e.charIndex ?? 0, e.length ?? 1)
              break
            case 'end':
              finish('end')
              break
            case 'interrupted':
            case 'cancelled':
              finish('cancel')
              break
            case 'error':
              finish('end')
              break
          }
        }
      })
    })
  }

  cancel(): void {
    this.token++
    chrome.tts.stop()
  }
}

/** 一般用途的聲音優先（macOS 的 Grandma、Rocko 這類是趣味聲音） */
const PREFERRED = /美佳|Meijia|婷婷|Tingting|Google 國語|Google 普通话|Google 普通話|Microsoft/i
const NOVELTY = /Grandma|Grandpa|Rocko|Reed|Sandy|Shelley|Eddy|Flo/i

/** 依設定的名字找聲音，找不到就用那個地區排第一的 */
export function pickVoice(voices: Voice[], name: string | null, cn: boolean): Voice | null {
  return voices.find((v) => v.name === name) ?? voices.find((v) => (cn ? /CN|Hans/i : /TW|Hant/i).test(v.lang)) ?? null
}

/** 聲音排序：台灣、一般用途、本機有 word 事件的優先 */
function rank(v: Voice): number {
  const region = /TW|Hant/i.test(v.lang) ? 0 : /CN|Hans/i.test(v.lang) ? 1 : 2
  const kind = PREFERRED.test(v.name) ? 0 : NOVELTY.test(v.name) ? 2 : 1
  return region * 100 + kind * 10 + (v.wordEvents ? 0 : 1) + (v.remote ? 2 : 0)
}
