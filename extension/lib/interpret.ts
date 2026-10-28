// 「開始解讀」：依選的範圍呼叫 AI（只有使用者按下去才會呼叫），每個範圍分開快取，加選範圍時只補做沒做的。
// 中途按停止（面板中斷連線）就停下來，已經回來的部分保留，下次接著做。
import type { CostEstimate, Interpretation, InterpretProgress, InterpretRequest, LectureItem, Scope, Segment } from './shared/types'
import { optionsVariant, type LessonOptions } from './shared/styles'
import { chunkFigures, chunkText, explainImages, explainParagraphs, summarize } from './lecture'
import { MAX_IMAGES_PER_DOC, prepareImages, type PreparedImage } from './images'
import { friendlyError, resolveTask, setDevBaseUrls, type ResolvedTask } from './llm'
import { devBaseUrls, getLlmConfig, isFakeLlm, loadCache, saveCache, type CachedInterpretation } from './store'

const SCOPES: Scope[] = ['summary', 'paragraphs', 'images', 'selection']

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
    if (!c || c.fingerprint !== fp) continue
    merge(result, scope, c.result)
    if (c.complete) complete.push(scope)
  }
  return { result, complete }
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

/** 按「開始解讀」之前顯示：要送出的字數、圖片張數、大約費用 */
export async function estimate(req: InterpretRequest): Promise<CostEstimate> {
  const { script, compatBaseUrl } = await getLlmConfig()
  const { complete } = await loadInterpretation(req)
  const todo = req.scopes.filter((s) => !complete.includes(s))
  let chars = 0
  let images = 0
  let outTokens = 0
  for (const scope of todo) {
    const segs = segsFor(scope, req)
    if (scope === 'images') {
      images += Math.min(segs.length, MAX_IMAGES_PER_DOC)
      outTokens += segs.length * 250
      continue
    }
    const n = segs.reduce((a, s) => a + s.text.length, 0)
    chars += scope === 'summary' ? Math.min(n, 40000) : n
    outTokens += scope === 'summary' ? 600 : Math.round(n * (req.options.detail === 'short' ? 0.4 : req.options.detail === 'detailed' ? 1.2 : 0.7))
  }
  const fake = await isFakeLlm()
  const local = script.provider === 'compat' && /localhost|127\.0\.0\.1/.test(compatBaseUrl)
  // 中文大約一個字一個 token；每張 1568 px 的圖約 1,600 token；每批還有提示詞
  const inTokens = chars * 1.1 + images * 1600 + 900 * Math.max(1, Math.ceil(chars / 5000))
  const price = script.provider === 'anthropic' ? PRICES[script.model] : undefined
  const usd = fake || local ? 0 : price ? (inTokens * price[0] + outTokens * price[1]) / 1e6 : null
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

  for (const scope of req.scopes) {
    if (signal.aborted) return
    const key = await cacheKey(scope, req)
    const cached = await loadCache(key)
    const entry: CachedInterpretation =
      cached && cached.fingerprint === fp
        ? cached
        : { key, result: {}, covered: [], complete: false, model: await modelTag(), updatedAt: '', fingerprint: fp }
    if (entry.complete) {
      report({ docKey: req.docKey, scope, progress: 1, result, done: true })
      continue
    }
    const save = async () => {
      entry.updatedAt = new Date().toISOString()
      await saveCache(entry)
      merge(result, scope, entry.result)
    }
    try {
      if (!fake && !llm) llm = await resolveTask('script')
      const segs = segsFor(scope, req)
      if (scope === 'summary') {
        entry.result.summary = await summarize({ llm, fake, title: req.title, segments: segs, options: req.options, signal })
        entry.complete = true
        await save()
        report({ docKey: req.docKey, scope, progress: 1, result, done: true })
        continue
      }
      if (scope === 'images') {
        const covered = new Set(entry.covered)
        const todo = segs.filter((s) => !covered.has(s.id))
        const order = new Map(req.segments.map((s, i) => [s.id, i]))
        const context = new Map(
          todo.map((s) => {
            const i = order.get(s.id) ?? 0
            const near = [req.segments[i - 1], req.segments[i + 1]].filter((x) => x && !x.figure).map((x) => x!.text.slice(0, 200))
            return [s.id, near.join(' … ')]
          })
        )
        let notice: string | undefined
        for (const batch of chunkFigures(todo)) {
          if (signal.aborted) return
          const images = await prepareImages(batch, req.images, imageCache, budget)
          const { notes, imagesDropped } = await explainImages({ llm, fake, title: req.title, figures: batch, context, images, options: req.options, signal })
          if (imagesDropped) notice = `「${llm?.task.model}」不能看圖，圖片解析略過了（換一個能看圖的模型就可以）`
          entry.result.images = [...(entry.result.images ?? []), ...notes].sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0))
          // PDF 的頁面畫面沒傳來就不算做過（下次再補）；網頁的圖下載失敗就算了，不要每次重試
          for (const s of batch) if (!s.figure?.imageKey || req.images?.[s.figure.imageKey]) covered.add(s.id)
          entry.covered = [...covered]
          entry.complete = covered.size >= segs.length
          await save()
          report({ docKey: req.docKey, scope, progress: covered.size / Math.max(1, segs.length), result, done: entry.complete, notice })
        }
        if (!todo.length || covered.size >= segs.length) {
          entry.complete = true
          await save()
          report({ docKey: req.docKey, scope, progress: 1, result, done: true, notice })
        }
        continue
      }
      // 逐段解說、選取範圍
      const field = scope === 'paragraphs' ? 'items' : 'selection'
      const covered = new Set(entry.covered)
      const order = new Map(req.segments.map((s, i) => [s.id, i]))
      const todo = segs.filter((s) => !covered.has(s.id))
      for (const chunk of chunkText(todo)) {
        if (signal.aborted) return
        const firstIdx = order.get(chunk[0].id) ?? 0
        const items = await explainParagraphs({
          llm,
          fake,
          title: req.title,
          chunk,
          previous: textSegs(req.segments.slice(Math.max(0, firstIdx - 2), firstIdx)),
          isFirst: firstIdx === 0,
          options: req.options,
          signal
        })
        const list: LectureItem[] = [...(entry.result[field] ?? []), ...items]
        list.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0))
        entry.result[field] = list
        for (const s of chunk) covered.add(s.id)
        entry.covered = [...covered]
        entry.complete = covered.size >= segs.length
        await save()
        report({ docKey: req.docKey, scope, progress: covered.size / Math.max(1, segs.length), result, done: entry.complete })
      }
      if (!entry.complete) {
        entry.complete = true
        await save()
      }
      report({ docKey: req.docKey, scope, progress: 1, result, done: true })
    } catch (e) {
      if (signal.aborted) return
      report({
        docKey: req.docKey,
        scope,
        progress: 0,
        result,
        done: false,
        error: friendlyError(e, llm?.task.provider, llm?.baseUrl, llm?.task.model)
      })
      return
    }
  }
}
