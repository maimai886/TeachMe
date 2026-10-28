// 播放引擎：一句一句唸（送進語音的單位是整句），同步高亮原文（段落淡色＋目前分句），
// 暫停／繼續（從目前這一小句的開頭接著唸）、上一段／下一段、點原文跳過去、插話提問。
import type { HighlightCmd } from '../messages'
import type { AskRequest, LectureItem, Segment } from '../shared/types'
import { forTts, ttsMismatch, utterancesOf, type Range } from '../shared/sentences'
import { scriptOf, toTraditional } from '../shared/chinese'
import type { HighlightUnit, PlaybackPrefs } from './prefs'
import { Speaker, type Voice } from './speech'

export type Status = 'idle' | 'playing' | 'paused' | 'waiting' | 'asking' | 'answering' | 'finished'
export type Part = 'script' | 'extra'

export interface QA {
  question: string
  answer: string
}

export interface PlayerState {
  status: Status
  index: number
  part: Part
  sentence: Range | null
  word: Range | null
  qa: QA | null
  answerWord: Range | null
  error: string | null
}

interface Unit {
  part: Part
  start: number
  end: number
  /** 白話解說：這句在講的原文分句 id */
  refs?: string[]
}

export interface PlayerHost {
  title: string
  segments: Map<string, Segment>
  order: Map<string, number>
  highlight(cmd: HighlightCmd): void
  /** 補充在原頁那段旁邊用小泡泡顯示；null 收起 */
  bubble?(segId: string | null, text: string | null): void
}

const EXTRA_LEAD = '補充：'

export class LessonPlayer {
  readonly speaker = new Speaker()
  private items: LectureItem[] = []
  private generating = false
  private unit = 0
  /** 繼續播放時從這個字開始（暫停時記下目前分句的開頭） */
  private resumeAt: number | null = null
  private runId = 0
  private listeners = new Set<() => void>()
  private history: QA[] = []
  private target: string | null = null
  private lastCmdKey = ''
  voices: { tw: Voice | null; cn: Voice | null } = { tw: null, cn: null }
  prefs!: PlaybackPrefs
  state: PlayerState = { status: 'idle', index: 0, part: 'script', sentence: null, word: null, qa: null, answerWord: null, error: null }

  constructor(private host: PlayerHost) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getState = (): PlayerState => this.state
  get lectureItems(): LectureItem[] {
    return this.items
  }
  /** 正在等「解讀中」的段落 */
  get waitingFor(): string | null {
    return this.target
  }

  private set(patch: Partial<PlayerState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  /** 講稿陸續回來時呼叫；用段落 id 記住目前位置，前面的段落晚到也不會跑掉 */
  setItems(items: LectureItem[], generating: boolean): void {
    const cur = this.items[this.state.index]
    const curId = cur && (cur.key ?? cur.sourceId)
    this.items = items
    this.generating = generating
    let index = this.state.index
    if (this.target) {
      const i = this.indexAtOrAfter(this.target)
      if (i >= 0) {
        index = i
        this.target = null
      }
    } else if (curId) {
      const i = items.findIndex((it) => (it.key ?? it.sourceId) === curId)
      if (i >= 0) index = i
    }
    if (index !== this.state.index) this.state = { ...this.state, index }
    if (this.state.status !== 'waiting') return this.set({})
    if (items[this.state.index] && !this.target) this.play()
    else if (!generating && !this.target) this.set({ status: items.length ? 'finished' : 'idle' })
    else this.set({})
  }

  private indexAtOrAfter(segId: string): number {
    const at = this.host.order.get(segId) ?? 0
    return this.items.findIndex((it) => !it.lead && (this.host.order.get(it.sourceId) ?? 0) >= at)
  }

  private units(item: LectureItem): Unit[] {
    const out: Unit[] = item.sentences?.length
      ? item.sentences.map((s) => ({ part: 'script' as const, start: s.start, end: s.end, refs: s.refs }))
      : utterancesOf(item.script).map((r) => ({ part: 'script' as const, ...r }))
    for (const r of utterancesOf(item.extra)) out.push({ part: 'extra', ...r })
    return out
  }

  // ---------- 原文高亮 ----------

  private emitHighlight(item: LectureItem | undefined, u: Unit | null, wordAbs: Range | null, scroll = false): void {
    if (!item) return this.host.highlight({ segId: null })
    const unit: HighlightUnit = this.prefs?.highlight ?? 'clause'
    const seg = this.host.segments.get(item.sourceId)
    // 沒有對應原文的句子（開場、收尾的總括）：收起高亮
    if (!seg) {
      if (this.lastCmdKey === '') return
      this.lastCmdKey = ''
      return this.host.highlight({ segId: null })
    }
    let clauses: Range[] | null = null
    let word: Range | null = null
    if (seg && u?.part === 'script' && unit !== 'paragraph') {
      if (item.verbatim) {
        const at = wordAbs?.start ?? u.start
        const c = seg.clauses.find((c) => at >= c.start && at < c.end)
        clauses = c ? [{ start: c.start, end: c.end }] : null
        if (unit === 'word' && wordAbs) word = wordAbs
      } else if (u.refs?.length) {
        const ids = new Set(u.refs)
        clauses = seg.clauses.filter((c) => ids.has(c.id)).map((c) => ({ start: c.start, end: c.end }))
      }
    }
    const key = `${item.sourceId}|${JSON.stringify(clauses)}|${unit === 'word' ? JSON.stringify(word) : ''}`
    if (key === this.lastCmdKey && !scroll) return
    this.lastCmdKey = key
    this.host.highlight({ segId: item.sourceId, clauses, word, scroll })
  }

  // ---------- 播放 ----------

  private bubbleFor = ''

  private goTo(index: number): void {
    this.unit = 0
    this.resumeAt = null
    if (this.bubbleFor) {
      this.bubbleFor = ''
      this.host.bubble?.(null, null)
    }
    this.set({ index, part: 'script', sentence: null, word: null })
    this.emitHighlight(this.items[index], null, null, true)
  }

  start(): void {
    if (this.target) {
      const i = this.indexAtOrAfter(this.target)
      if (i >= 0) {
        this.target = null
        this.state = { ...this.state, index: i }
      } else {
        this.stop()
        return this.set({ status: 'waiting', sentence: null, word: null })
      }
    }
    this.goTo(this.state.index)
    this.play()
  }

  private play(): void {
    const id = ++this.runId
    this.set({ status: 'playing', error: null })
    void this.run(id)
  }

  /** 這段文字用哪個聲音、唸什麼字（簡繁處理） */
  private voiceFor(text: string): { voice: Voice | null; say: string } {
    const s = scriptOf(text)
    const s2t = this.prefs?.scriptMode === 's2t'
    const voice = s2t ? this.voices.tw : s === 'hans' ? (this.voices.cn ?? this.voices.tw) : (this.voices.tw ?? this.voices.cn)
    const say = forTts(s2t && s === 'hans' ? toTraditional(text) : text)
    // 送進語音的字必須就是原文（只允許一對一替換），不然會漏唸、高亮也會跑掉
    const bad = ttsMismatch(text, say, s2t)
    if (bad >= 0) {
      console.warn('[TeachMe] 送進語音的字和原文不同，改送原文', { at: bad, source: text, said: say })
      return { voice, say: text }
    }
    return { voice, say }
  }

  private async run(id: number): Promise<void> {
    let lastIndex = -1
    while (id === this.runId) {
      const item = this.items[this.state.index]
      if (!item) {
        this.set({ status: this.generating ? 'waiting' : 'finished', sentence: null, word: null })
        if (!this.generating) this.emitHighlight(undefined, null, null)
        return
      }
      const units = this.units(item)
      if (this.unit >= units.length) {
        this.goTo(this.state.index + 1)
        continue
      }
      const u = units[this.unit]
      const text = u.part === 'script' ? item.script : item.extra
      const from = this.resumeAt !== null && this.resumeAt >= u.start && this.resumeAt < u.end ? this.resumeAt : u.start
      this.resumeAt = null
      const body = text.slice(from, u.end)
      const lead = u.part === 'extra' && u.start === 0 && from === 0 ? EXTRA_LEAD : ''
      const { voice, say } = this.voiceFor(body)
      // 開始唸補充：在原頁那段旁邊顯示泡泡（換段時收起）
      if (u.part === 'extra' && this.bubbleFor !== item.sourceId) {
        this.bubbleFor = item.sourceId
        this.host.bubble?.(item.sourceId, item.extra)
      }
      this.set({ part: u.part, sentence: { start: u.start, end: u.end }, word: null })
      this.emitHighlight(item, u, item.verbatim && u.part === 'script' ? { start: from, end: from + 1 } : null, this.state.index !== lastIndex)
      lastIndex = this.state.index
      const r = await this.speaker.speak(lead + say, {
        voice,
        rate: this.prefs?.rate ?? 1,
        volume: this.prefs?.volume ?? 1,
        onProgress: (i, len) => {
          const local = i - lead.length
          if (local < 0) return
          const w = { start: from + local, end: Math.min(u.end, from + local + Math.max(1, len)) }
          this.set({ word: w })
          if (item.verbatim && u.part === 'script') this.emitHighlight(item, u, w)
        }
      })
      if (r === 'cancel' || id !== this.runId) return
      this.unit++
    }
  }

  private stop(): void {
    this.runId++
    this.speaker.cancel()
  }

  /** 暫停：記下目前這一小句的開頭，繼續時從那裡唸 */
  pause(): void {
    if (this.state.status !== 'playing' && this.state.status !== 'waiting') return
    const item = this.items[this.state.index]
    const seg = item && this.host.segments.get(item.sourceId)
    if (item?.verbatim && this.state.part === 'script' && this.state.word && seg) {
      const at = this.state.word.start
      const c = seg.clauses.find((c) => at >= c.start && at < c.end)
      if (c) this.resumeAt = c.start
    }
    this.stop()
    this.set({ status: 'paused', word: null })
  }

  resume(): void {
    this.stop()
    this.set({ answerWord: null })
    if (!this.items[this.state.index] && !this.generating && !this.target) return this.set({ status: 'finished' })
    if (this.target) return this.start()
    this.play()
  }

  toggle(): void {
    const s = this.state.status
    if (s === 'idle' || s === 'finished') {
      if (s === 'finished') this.state = { ...this.state, index: 0 }
      this.start()
    } else if (s === 'playing' || s === 'waiting') this.pause()
    else this.resume()
  }

  private moveTo(index: number, autoplay = false): void {
    if (index < 0 || index >= Math.max(1, this.items.length)) return
    const wasPlaying = autoplay || this.state.status === 'playing' || this.state.status === 'waiting'
    this.stop()
    this.target = null
    this.goTo(index)
    if (wasPlaying) this.play()
    else this.set({ status: 'paused' })
  }

  next(): void {
    this.moveTo(this.state.index + 1)
  }

  /** 上一句／下一句（跨段時接到上一段的最後一句、下一段的第一句） */
  nextSentence(): void {
    const item = this.items[this.state.index]
    if (!item) return
    if (this.unit + 1 < this.units(item).length) return this.restartAtUnit(this.unit + 1)
    this.moveTo(this.state.index + 1, true)
  }

  prevSentence(): void {
    if (this.unit > 0) return this.restartAtUnit(this.unit - 1)
    const prev = this.items[this.state.index - 1]
    if (!prev) return this.restartAtUnit(0)
    this.stop()
    this.goTo(this.state.index - 1)
    this.unit = Math.max(0, this.units(prev).length - 1)
    this.play()
  }

  private restartAtUnit(k: number): void {
    this.stop()
    this.unit = k
    this.resumeAt = null
    this.play()
  }
  prev(): void {
    this.moveTo(this.unit > 0 ? this.state.index : this.state.index - 1)
  }
  seek(index: number): void {
    if (index !== this.state.index) this.moveTo(index)
  }

  /**
   * 點原文跳過去（就算暫停也直接開始播）：原文朗讀從點到的那一小句開始；白話解說從那段講稿的開頭。
   * 那段還在解讀中：先等，回來後自動接著播。
   */
  jumpTo(segId: string, offset = 0): void {
    const i = this.items.findIndex((it) => !it.lead && it.sourceId === segId)
    if (i < 0) {
      if (this.generating) {
        this.stop()
        this.target = segId
        this.set({ status: 'waiting', sentence: null, word: null })
        this.host.highlight({ segId, scroll: false })
        return
      }
      const j = this.indexAtOrAfter(segId)
      if (j >= 0) this.moveTo(j, true)
      return
    }
    this.stop()
    this.target = null
    this.goTo(i)
    const item = this.items[i]
    const seg = this.host.segments.get(segId)
    if (item.verbatim && seg && offset > 0) {
      const c = seg.clauses.find((c) => offset >= c.start && offset < c.end)
      const at = c ? c.start : offset
      const units = this.units(item)
      const k = units.findIndex((u) => u.part === 'script' && at >= u.start && at < u.end)
      if (k >= 0) {
        this.unit = k
        this.resumeAt = at
      }
    }
    this.play()
  }

  /** 從字幕上點某一句 */
  jumpToSentence(start: number, part: Part): void {
    const item = this.items[this.state.index]
    if (!item) return
    const k = this.units(item).findIndex((u) => u.part === part && start >= u.start && start < u.end)
    if (k < 0) return
    this.stop()
    this.unit = k
    this.resumeAt = start
    this.play()
  }

  /** 播一份臨時的清單（全頁重點、某張圖的解析），播完回到原本的位置 */
  playOnce(item: LectureItem): void {
    this.stop()
    const saved = { items: this.items, index: this.state.index, generating: this.generating }
    this.items = [item]
    this.generating = false
    this.state = { ...this.state, index: 0 }
    this.unit = 0
    const id = ++this.runId
    this.set({ status: 'playing' })
    void (async () => {
      const units = this.units(item)
      for (const u of units) {
        if (id !== this.runId) return
        const text = u.part === 'script' ? item.script : item.extra
        const { voice, say } = this.voiceFor(text.slice(u.start, u.end))
        this.set({ part: u.part, sentence: { start: u.start, end: u.end }, word: null })
        const r = await this.speaker.speak(say, {
          voice,
          rate: this.prefs?.rate ?? 1,
          volume: this.prefs?.volume ?? 1,
          onProgress: (i, len) => this.set({ word: { start: u.start + i, end: Math.min(u.end, u.start + i + len) } })
        })
        if (r === 'cancel') break
      }
      if (id !== this.runId) {
        this.items = saved.items
        this.generating = saved.generating
        return
      }
      this.items = saved.items
      this.generating = saved.generating
      this.unit = 0
      this.set({ status: 'paused', index: saved.index, sentence: null, word: null })
    })()
  }

  applyVoiceChange(): void {
    if (this.state.status === 'playing') {
      this.stop()
      this.play()
    }
  }

  async ask(question: string, style: { style: string; customStyle: string }): Promise<void> {
    const q = question.trim()
    const all = [...this.host.segments.values()]
    // 正在唸全頁重點（原頁沒有對應段落）或還沒開始播：拿第一段當上下文
    const item = this.items[this.state.index] ?? { sourceId: all[0]?.id ?? '', script: '', extra: '' }
    const seg = this.host.segments.get(item.sourceId) ?? all.find((s) => !s.figure)
    if (!q || !seg) return
    this.stop()
    const id = this.runId
    this.set({ status: 'asking', qa: { question: q, answer: '' }, answerWord: null, error: null })
    const at = this.host.order.get(seg.id) ?? 0
    const req: AskRequest = {
      title: this.host.title,
      ...style,
      question: q,
      current: { segment: seg, item },
      before: all.slice(Math.max(0, at - 3), at).filter((s) => !s.figure),
      after: all.slice(at + 1, at + 3).filter((s) => !s.figure),
      recent: this.items
        .slice(Math.max(0, this.state.index - 3), this.state.index)
        .map((it) => (it.key?.startsWith('fig:') ? `（圖片解說）${it.script}` : it.script))
        .filter(Boolean),
      history: this.history
    }
    const res = (await chrome.runtime.sendMessage({ bg: 'ask', req })) as { answer?: string; error?: string }
    if (id !== this.runId) return
    if (!res?.answer) return this.set({ status: 'paused', qa: null, error: `提問失敗：${res?.error ?? '沒有回應'}` })
    const answer = res.answer
    this.history.push({ question: q, answer })
    this.set({ status: 'answering', qa: { question: q, answer } })
    for (const r of utterancesOf(answer)) {
      const { voice, say } = this.voiceFor(answer.slice(r.start, r.end))
      const res2 = await this.speaker.speak(say, {
        voice,
        rate: this.prefs?.rate ?? 1,
        volume: this.prefs?.volume ?? 1,
        onProgress: (i, len) => this.set({ answerWord: { start: r.start + i, end: Math.min(r.end, r.start + i + len) } })
      })
      if (res2 === 'cancel' || id !== this.runId) return
    }
    this.resume()
  }

  dispose(): void {
    this.stop()
    this.listeners.clear()
  }
}
