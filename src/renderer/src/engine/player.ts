// 播放引擎：照講稿一句一句唸、同步高亮原文、處理暫停／上一段／下一段／插話提問。
// 只透過 LessonSource 碰原文，所以 PDF 和之後的網頁來源共用這一份。
import type { LectureItem } from '@shared/types'
import type { LessonSource } from '../sources/types'
import { Speaker, splitSentences } from './speech'

export type Status = 'idle' | 'playing' | 'paused' | 'waiting' | 'asking' | 'answering' | 'finished'
export type Part = 'script' | 'extra'

export interface Range {
  start: number
  end: number
}

export interface QA {
  question: string
  answer: string
}

export interface PlayerState {
  status: Status
  index: number
  /** 目前這句在哪個部分、哪個位置 */
  part: Part
  sentence: Range | null
  /** 正在唸的字 */
  word: Range | null
  /** 目前或最近一次的問答；answerWord 是答案裡正在唸的字 */
  qa: QA | null
  answerWord: Range | null
  error: string | null
}

interface Unit {
  part: Part
  start: number
  end: number
  say: string
  /** say 前面加的引導語長度（字幕不顯示） */
  prefix: number
}

const EXTRA_LEAD = '補充一下，'

export class LessonPlayer {
  readonly speaker = new Speaker()
  private items: LectureItem[] = []
  private generating = false
  private unit = 0
  private runId = 0
  private listeners = new Set<() => void>()
  private history: QA[] = []
  /** 原文上目前亮的是哪一段講稿（-1：沒有）；講稿晚到時靠它補亮 */
  private highlighted = -1
  state: PlayerState = {
    status: 'idle',
    index: 0,
    part: 'script',
    sentence: null,
    word: null,
    qa: null,
    answerWord: null,
    error: null
  }

  constructor(private source: LessonSource) {
    source.onSegmentClick = (id) => this.jumpTo(id)
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  getState = (): PlayerState => this.state

  get lectureItems(): LectureItem[] {
    return this.items
  }

  private set(patch: Partial<PlayerState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  /** 講稿陸續產生時呼叫；在等下一段的話就接著講 */
  setItems(items: LectureItem[], generating: boolean): void {
    // 講稿可能從中間先產生、前面的晚點才補進來：用段落 id 記住目前在哪，位置才不會跑掉
    const curId = this.items[this.state.index]?.sourceId
    this.items = items
    this.generating = generating
    let index = this.state.index
    const t = this.resolveTarget()
    if (t >= 0) index = t
    else if (!this.target && curId) {
      const i = items.findIndex((it) => it.sourceId === curId)
      if (i >= 0) index = i
    }
    if (index !== this.state.index) {
      this.state = { ...this.state, index }
      this.highlighted = items[index] && this.highlighted >= 0 ? index : this.highlighted
    }
    if (this.state.status !== 'waiting') return this.set({})
    if (items[this.state.index] && !this.target) this.play()
    // 講稿產生失敗或中斷、這裡又沒東西可講：回到「開始」讓使用者重試
    else if (!generating) this.set({ status: items.length ? 'finished' : 'idle', sentence: null, word: null })
    else this.set({})
  }

  /** 新講稿還沒產生到目前的位置：等它產生到這段（或原文順序上的下一段）再接著播 */
  private target: { id: string; order: Map<string, number> } | null = null

  /** 目標段落已經有講稿了：回傳它的位置並清掉目標；還沒有就回傳 -1 */
  private resolveTarget(): number {
    if (!this.target) return -1
    const { id, order } = this.target
    const at = order.get(id) ?? 0
    const i = this.items.findIndex((it) => (order.get(it.sourceId) ?? 0) >= at)
    if (i >= 0) this.target = null
    return i
  }
  waitFor(sourceId: string, order: Map<string, number>): void {
    this.target = { id: sourceId, order }
  }

  private units(item: LectureItem): Unit[] {
    const out: Unit[] = splitSentences(item.script).map((r) => ({
      part: 'script' as const,
      ...r,
      say: item.script.slice(r.start, r.end),
      prefix: 0
    }))
    splitSentences(item.extra).forEach((r, i) => {
      const lead = i === 0 ? EXTRA_LEAD : ''
      out.push({ part: 'extra', ...r, say: lead + item.extra.slice(r.start, r.end), prefix: lead.length })
    })
    return out
  }

  private goTo(index: number): void {
    this.unit = 0
    const item = this.items[index]
    this.set({ index, part: 'script', sentence: null, word: null })
    this.source.highlight(item?.sourceId ?? null)
    this.highlighted = item ? index : -1
  }

  start(): void {
    const t = this.resolveTarget()
    if (t >= 0) this.state = { ...this.state, index: t }
    if (this.target) {
      // 等講稿產生到目前的位置
      this.stop()
      this.set({ status: 'waiting', sentence: null, word: null })
      return
    }
    this.goTo(this.state.index)
    this.play()
  }

  private play(): void {
    const id = ++this.runId
    this.set({ status: 'playing', error: null })
    void this.run(id)
  }

  private async run(id: number): Promise<void> {
    while (id === this.runId) {
      const item = this.items[this.state.index]
      if (!item) {
        this.set({ status: this.generating ? 'waiting' : 'finished', sentence: null, word: null })
        return
      }
      if (this.highlighted !== this.state.index) {
        this.source.highlight(item.sourceId)
        this.highlighted = this.state.index
      }
      const units = this.units(item)
      if (this.unit >= units.length) {
        this.goTo(this.state.index + 1)
        continue
      }
      const u = units[this.unit]
      this.set({ part: u.part, sentence: { start: u.start, end: u.end }, word: null })
      const r = await this.speaker.speak(u.say, (i, len) => {
        const local = i - u.prefix
        if (local < 0) return
        this.set({ word: { start: u.start + local, end: Math.min(u.end, u.start + local + len) } })
      })
      if (r === 'cancel' || id !== this.runId) return
      this.unit++
    }
  }

  private stop(): void {
    this.runId++
    this.speaker.cancel()
  }

  pause(): void {
    if (this.state.status !== 'playing' && this.state.status !== 'waiting') return
    this.stop()
    this.set({ status: 'paused', word: null })
  }

  /** 繼續播放：從目前這句開頭重唸；回答中按繼續會跳過剩下的答案 */
  resume(): void {
    this.stop()
    this.set({ answerWord: null })
    if (!this.items[this.state.index] && !this.generating) return this.set({ status: 'finished' })
    this.source.highlight(this.items[this.state.index]?.sourceId ?? null)
    this.play()
  }

  /** 聲音、語速、音量改了：正在唸的話，從這句開頭用新設定重唸 */
  applyVoiceChange(): void {
    if (this.state.status === 'playing') {
      this.stop()
      this.play()
    }
  }

  toggle(): void {
    const s = this.state.status
    if (s === 'idle' || s === 'finished') {
      if (s === 'finished') this.set({ index: 0 })
      this.start()
    } else if (s === 'playing' || s === 'waiting') this.pause()
    else this.resume()
  }

  private moveTo(index: number): void {
    if (index < 0 || index >= Math.max(1, this.items.length)) return
    const wasPlaying = this.state.status === 'playing' || this.state.status === 'waiting'
    this.stop()
    this.goTo(index)
    if (wasPlaying) this.play()
    else if (this.state.status === 'idle' || this.state.status === 'finished') this.set({ status: 'paused' })
  }

  next(): void {
    this.moveTo(this.state.index + 1)
  }

  prev(): void {
    // 這段已經講了一部分：先回到這段開頭；剛開始講才退到上一段
    this.moveTo(this.unit > 0 ? this.state.index : this.state.index - 1)
  }

  /** 跳到第 index 段講稿（進度條） */
  seek(index: number): void {
    if (index !== this.state.index) this.moveTo(index)
  }

  /** 換了講稿（模式、風格）後回到同一個位置：找同一段，沒有就找原文順序上最近的下一段 */
  seekToSource(sourceId: string, order: Map<string, number>): void {
    let i = this.items.findIndex((it) => it.sourceId === sourceId)
    if (i < 0) {
      const at = order.get(sourceId) ?? 0
      i = this.items.findIndex((it) => (order.get(it.sourceId) ?? 0) >= at)
    }
    if (i > 0) this.moveTo(i)
  }

  jumpTo(sourceId: string): void {
    const i = this.items.findIndex((it) => it.sourceId === sourceId)
    if (i >= 0) this.moveTo(i)
  }

  /** 暫停中提問：問 AI、把答案唸出來，唸完回到原處繼續播放 */
  /** 提問的回答也用目前的講解風格 */
  askStyle = { style: 'plain', customStyle: '' }

  async ask(question: string, title: string): Promise<void> {
    const q = question.trim()
    const item = this.items[this.state.index]
    if (!q || !item) return
    this.stop()
    const id = this.runId
    this.set({ status: 'asking', qa: { question: q, answer: '' }, answerWord: null, error: null })

    const segs = this.source.segments
    const at = segs.findIndex((s) => s.id === item.sourceId)
    let answer: string
    try {
      answer = await window.teachme.ask({
        title,
        ...this.askStyle,
        question: q,
        current: { segment: segs[at], item },
        before: segs.slice(Math.max(0, at - 3), at),
        after: segs.slice(at + 1, at + 3),
        history: this.history
      })
    } catch (e) {
      if (id !== this.runId) return
      const msg = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      return this.set({ status: 'paused', qa: null, error: `提問失敗：${msg}` })
    }
    if (id !== this.runId) return
    this.history.push({ question: q, answer })
    this.set({ status: 'answering', qa: { question: q, answer } })

    for (const r of splitSentences(answer)) {
      const res = await this.speaker.speak(answer.slice(r.start, r.end), (i, len) =>
        this.set({ answerWord: { start: r.start + i, end: Math.min(r.end, r.start + i + len) } })
      )
      if (res === 'cancel' || id !== this.runId) return
    }
    this.resume()
  }

  dispose(): void {
    this.stop()
    this.listeners.clear()
  }
}
