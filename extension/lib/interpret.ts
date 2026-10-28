// 「開始解讀」：依選的範圍呼叫 AI（只有使用者按下去才會呼叫），每個範圍分開快取，加選範圍時只補做沒做的。
// 中途按停止（面板中斷連線）就停下來，已經回來的部分保留，下次接著做。
import type { CostEstimate, Interpretation, InterpretProgress, InterpretRequest, LectureItem, Scope, Segment } from './shared/types'
import { optionsVariant, type LessonOptions } from './shared/styles'
import { chunkFigures, chunkText, explainImages, explainParagraphs, summarize } from './lecture'
import { MAX_IMAGES_PER_DOC, prepareImages, type PreparedImage } from './images'
import { friendlyError, resolveTask, setDevBaseUrls, type ResolvedTask } from './llm'
import { devBaseUrls, getLlmConfig, isFakeLlm, loadCache, saveCache, type CachedInterpretation } from './store'

const SCOPES: Scope[] = ['summary', 'paragraphs', 'images', 'selection']
// 「開始解讀」的範圍見 shared/types.ts 的 Coverage／COVERAGE_SCOPES

function hash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

const fingerprintOf = (segs: Segment[]) => hash(segs.map((s) => `${s.id}\u0000${s.text}`).join('\u0001'))
const textSegs = (segs: Segment[]) => segs.filter((s) => !s.figure)
const figureSegs = (segs: Segment[]) => segs.filter((s) => s.figure)

/** 這個範圍要處理的段落 */
function segsFor(scope: Scope, req: Pick<InterpretRequest, 'segments' | 'selectedIds'>): Segment[] {
  if (scope === 'paragraphs') return textSegs(req.segments)
  if (scope === 'images') return figureSegs(req.segments)
  if (scope === 'selection') {
    const sel = new Set(req.selectedIds ?? [])
    return textSegs(req.segments).filter((s) => sel.has(s.id))
  }
  return textSegs(req.segments)
}

async function modelTag(): Promise<string> {
  if (await isFakeLlm()) return 'fake'
  const { script } = await getLlmConfig()
  return `${script.provider}:${script.model}`
}

/** 快取 key：頁面＋範圍＋風格＋詳細程度＋模型（選取範圍再加選了哪些段落） */
async function cacheKey(scope: Scope, req: Pick<InterpretRequest, 'docKey' | 'options' | 'selectedIds'>): Promise<string> {
  const sel = scope === 'selection' ? `|${hash((req.selectedIds ?? []).join(','))}` : ''
  const o: LessonOptions = { ...req.options, mode: 'explain' }
  return `${req.docKey}|${scope}|${optionsVariant(o)}|${await modelTag()}${sel}`
}

/** 讀已經解讀過的部分（不呼叫 AI） */
export async function loadInterpretation(
  req: Pick<InterpretRequest, 'docKey' | 'segments' | 'options' | 'selectedIds'>
): Promise<{ result: Interpretation; complete: Scope[] }> {
  const result: Interpretation = {}
  const complete: Scope[] = []
  const fp = fingerprintOf(req.segments)
  for (const scope of SCOPES) {
    if (scope === 'selection' && !req.selectedIds?.length) continue
    const c = await loadCache(await cacheKey(scope, req))
    if (!c || c.fingerprint !== fp || !isUsable(scope, c.result)) continue
    merge(result, scope, c.result)
    if (c.complete) complete.push(scope)
  }
  return { result, complete }
}

/** 舊版只有重點清單、沒有開場講稿的快取不算解讀過（重做全頁講解） */
function isUsable(scope: Scope, r: Interpretation): boolean {
  return scope !== 'summary' || !!r.summary?.intro?.length
}

function merge(into: Interpretation, scope: Scope, from: Interpretation): void {
  if (scope === 'summary') into.summary = from.summary
  if (scope === 'paragraphs') into.items = from.items
  if (scope === 'images') into.images = from.images
  if (scope === 'selection') into.selection = from.selection
}

/** 美元／百萬 token（輸入、輸出）。不知道的模型回 null（畫面顯示「依官方價格」） */
const PRICES: Record<string, [number, number]> = {
  'claude-fable-5-1': [10, 50],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5]
}

/**
 * 估算用的 token 數，2026-10-28 用真的 Claude 在 hello-agents 第二章（19,822 字、12 張圖）量的：
 * - 開場和重點：輸入約 1.65 token／字（原文加分句標記）＋提示詞，輸出約 1,000～3,000
 * - 逐段解說：每批輸入約 2 token／字（分句標記、前文、提示詞、JSON 格式說明），
 *   輸出約 1.9 token／字（Sonnet 5.5，含思考；Haiku 5.5 思考多，約 2.5 倍）
 * - 圖片：每張輸入約 1,750、輸出約 200
 * 寧可估高：再乘 1.2 的保險係數。
 */
const EST = {
  summaryInPerChar: 1.7,
  summaryInFixed: 1500,
  summaryOut: 3000,
  paraInPerChar: 2.0,
  paraInPerChunk: 1500,
  paraOutPerChar: 1.9,
  imageIn: 2000,
  imageOut: 300,
  margin: 1.2
}
const DETAIL_OUT: Record<string, number> = { short: 0.6, standard: 1, detailed: 1.5 }
/** 思考比較多的模型，輸出 token 要再乘上去 */
const thinkingFactor = (model: string) => (/haiku/.test(model) ? 2.5 : 1)

/** 按「開始解讀」之前顯示：要送出的字數、圖片張數、大約費用（寧可估高） */
export async function estimate(req: InterpretRequest): Promise<CostEstimate> {
  const { script, compatBaseUrl } = await getLlmConfig()
  const { complete } = await loadInterpretation(req)
  const todo = req.scopes.filter((s) => !complete.includes(s))
  let chars = 0
  let images = 0
  let inTokens = 0
  let outTokens = 0
  const think = thinkingFactor(script.model)
  for (const scope of todo) {
    const segs = segsFor(scope, req)
    if (scope === 'images') {
      const n = Math.min(segs.length, MAX_IMAGES_PER_DOC)
      images += n
      inTokens += n * EST.imageIn
      outTokens += n * EST.imageOut * think
      continue
    }
    const n = segs.reduce((a, s) => a + s.text.length, 0)
    // 字數顯示原文有多少字（開場和逐段讀的是同一份原文，不重複算）
    chars = Math.max(chars, n)
    if (scope === 'summary') {
      inTokens += Math.min(n, 40000) * EST.summaryInPerChar + EST.summaryInFixed
      outTokens += EST.summaryOut
      continue
    }
    inTokens += n * EST.paraInPerChar + chunkText(segs).length * EST.paraInPerChunk
    outTokens += n * EST.paraOutPerChar * (DETAIL_OUT[req.options.detail] ?? 1) * think
  }
  const fake = await isFakeLlm()
  const local = script.provider === 'compat' && /localhost|127\.0\.0\.1/.test(compatBaseUrl)
  const price = script.provider === 'anthropic' ? PRICES[script.model] : undefined
  const usd = fake || local ? 0 : price ? ((inTokens * price[0] + outTokens * price[1]) / 1e6) * EST.margin : null
  return { chars, images, usd, model: fake ? '測試模式' : script.model, cached: complete }
}

/** 解讀；每完成一批就回報一次 */
export async function interpret(req: InterpretRequest, report: (p: InterpretProgress) => void, signal: AbortSignal): Promise<void> {
  setDevBaseUrls(await devBaseUrls())
  const fake = await isFakeLlm()
  let llm: ResolvedTask | null = null
  const fp = fingerprintOf(req.segments)
  const result: Interpretation = (await loadInterpretation(req)).result
  const imageCache = new Map<string, PreparedImage | null>()
  const budget = { left: MAX_IMAGES_PER_DOC }
  const order = new Map(req.segments.map((s, i) => [s.id, i]))
  const byOrder = <T extends { sourceId: string }>(a: T, b: T) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0)
  let notice: string | undefined

  // 每個範圍一筆快取
  const entries = new Map<Scope, CachedInterpretation>()
  const entryOf = async (scope: Scope) => {
    const hit = entries.get(scope)
    if (hit) return hit
    const key = await cacheKey(scope, req)
    const cached = await loadCache(key)
    const entry: CachedInterpretation =
      cached && cached.fingerprint === fp && isUsable(scope, cached.result)
        ? cached
        : { key, result: {}, covered: [], complete: false, model: await modelTag(), updatedAt: '', fingerprint: fp }
    entries.set(scope, entry)
    return entry
  }
  const save = async (scope: Scope, entry: CachedInterpretation) => {
    entry.updatedAt = new Date().toISOString()
    await saveCache(entry)
    merge(result, scope, entry.result)
  }
  const send = (scope: Scope, progress: number, done: boolean) => report({ docKey: req.docKey, scope, progress, result, done, notice })
  const ai = async () => {
    if (!fake && !llm) llm = await resolveTask('script')
    return llm
  }

  /** 全頁講稿的開場、重點、收尾 */
  const doSummary = async () => {
    const entry = await entryOf('summary')
    if (entry.complete) return
    entry.result.summary = await summarize({ llm: await ai(), fake, title: req.title, segments: segsFor('summary', req), options: req.options, signal })
    entry.complete = true
    await save('summary', entry)
  }

  /** 講這幾張圖（已經講過的略過） */
  const doImages = async (figs: Segment[], total: number) => {
    const entry = await entryOf('images')
    const covered = new Set(entry.covered)
    const todo = figs.filter((s) => !covered.has(s.id))
    if (!todo.length) return
    const context = new Map(
      todo.map((s) => {
        const i = order.get(s.id) ?? 0
        const near = [req.segments[i - 1], req.segments[i + 1]].filter((x) => x && !x.figure).map((x) => x!.text.slice(0, 200))
        return [s.id, near.join(' … ')]
      })
    )
    for (const batch of chunkFigures(todo)) {
      if (signal.aborted) return
      const images = await prepareImages(batch, req.images, imageCache, budget)
      const { notes, imagesDropped } = await explainImages({ llm: await ai(), fake, title: req.title, figures: batch, context, images, options: req.options, signal })
      if (imagesDropped) notice = `「${(llm as ResolvedTask | null)?.task.model}」不能看圖，圖片解析略過了（換一個能看圖的模型就可以）`
      entry.result.images = [...(entry.result.images ?? []), ...notes].sort(byOrder)
      // PDF 的頁面畫面沒傳來就不算做過（下次再補）；網頁的圖下載失敗就算了，不要每次重試
      for (const s of batch) if (!s.figure?.imageKey || req.images?.[s.figure.imageKey]) covered.add(s.id)
      entry.covered = [...covered]
      entry.complete = covered.size >= total
      await save('images', entry)
    }
  }

  /** 逐段解說（或選取的段落），每批回來就回報；beforeChunk 在每批之前先做（全頁解讀：先講這批範圍裡的圖） */
  const doParagraphs = async (scope: 'paragraphs' | 'selection', beforeChunk?: (lastIdx: number) => Promise<void>) => {
    const entry = await entryOf(scope)
    const field = scope === 'paragraphs' ? 'items' : 'selection'
    const segs = segsFor(scope, req)
    const covered = new Set(entry.covered)
    const todo = segs.filter((s) => !covered.has(s.id))
    for (const chunk of chunkText(todo)) {
      if (signal.aborted) return
      const firstIdx = order.get(chunk[0].id) ?? 0
      await beforeChunk?.(order.get(chunk[chunk.length - 1].id) ?? 0)
      if (signal.aborted) return
      const items = await explainParagraphs({
        llm: await ai(),
        fake,
        title: req.title,
        chunk,
        previous: textSegs(req.segments.slice(Math.max(0, firstIdx - 2), firstIdx)),
        isFirst: firstIdx === 0 || chunk[0].id === segs[0]?.id,
        afterIntro: scope === 'paragraphs',
        options: req.options,
        signal
      })
      entry.result[field] = [...(entry.result[field] ?? []), ...items].sort(byOrder)
      for (const s of chunk) covered.add(s.id)
      entry.covered = [...covered]
      entry.complete = covered.size >= segs.length
      await save(scope, entry)
      send(scope, covered.size / Math.max(1, segs.length), false)
    }
    if (!entry.complete) {
      entry.complete = true
      await save(scope, entry)
    }
  }

  const scopes = req.scopes
  const last: Scope = scopes[scopes.length - 1]
  try {
    if (scopes.includes('paragraphs')) {
      // 全頁解讀：開場 → 依原文順序逐段（每批之前先講這批範圍裡的圖）→ 剩下的圖；清單只會往後長，回來第一批就能從頭播
      await doSummary()
      send('summary', 0.05, false)
      const figs = figureSegs(req.segments)
      let doneUpTo = -1
      const withImages = scopes.includes('images')
      await doParagraphs('paragraphs', async (lastIdx) => {
        if (!withImages) return
        // 這批最後一段之前的圖，加上緊接在後面的圖（圖說常在圖的下一段）
        const nextText = req.segments.findIndex((s, i) => i > lastIdx && !s.figure)
        const until = nextText < 0 ? req.segments.length : nextText
        await doImages(figs.filter((f) => { const i = order.get(f.id) ?? 0; return i > doneUpTo && i < until }), figs.length)
        doneUpTo = until - 1
      })
      if (signal.aborted) return
      if (withImages) {
        await doImages(figs, figs.length)
        const e = await entryOf('images')
        if (!e.complete) {
          e.complete = true
          await save('images', e)
        }
      }
    } else if (scopes.includes('selection')) {
      await doParagraphs('selection')
    } else if (scopes.includes('images')) {
      const figs = figureSegs(req.segments)
      for (const f of figs) {
        if (signal.aborted) return
        await doImages([f], figs.length)
        send('images', ((await entryOf('images')).covered.length) / Math.max(1, figs.length), false)
      }
      const e = await entryOf('images')
      e.complete = true
      await save('images', e)
    }
    if (signal.aborted) return
    for (const scope of scopes) send(scope, 1, true)
  } catch (e) {
    if (signal.aborted) return
    const t = llm as ResolvedTask | null
    report({ docKey: req.docKey, scope: last, progress: 0, result, done: false, error: friendlyError(e, t?.task.provider, t?.baseUrl, t?.task.model) })
  }
}
