import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
  AskRequest,
  GenerateRequest,
  Lecture,
  LectureProgress,
  LectureStyle,
  LlmSettingsPatch,
  LlmSettingsView,
  OpenedFile,
  ProviderId,
  ViewBounds
} from '@shared/types'
import { answerQuestion, chunkSegments, generateChunk } from './lecture'
import { friendlyError, listModels, resolveTask, testTask, type ResolvedTask } from './llm'
import {
  FAKE_LLM,
  FAKE_MODEL,
  getLlmConfig,
  loadLecture,
  resolveKey,
  saveLecture,
  scriptKeyStatus,
  setLlmConfig,
  setProviderKey
} from './store'
import { WebHost } from './web'
import { MAX_IMAGES_PER_DOC, prepareImages, type PreparedImage } from './images'

/** 快取變體：語氣＋講稿用的 AI 來源和模型，換任何一個就是另一份講稿 */
async function variantOf(style: LectureStyle): Promise<string> {
  if (FAKE_LLM) return `${style}-fake`
  const { script } = await getLlmConfig()
  return `${style}-${script.provider}-${script.model}`
}

let win: BrowserWindow | null = null
let web: WebHost | null = null
const running = new Map<string, AbortController>()

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 520,
    minHeight: 480,
    title: 'TeachMe',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  web = new WebHost(win)
  win.on('closed', () => {
    win = null
    web = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function send(p: LectureProgress): void {
  win?.webContents.send('lecture:progress', p)
}

/** 分批產生講稿；每批完成就存檔並通知畫面，所以第一批好了就能開始上課。中斷後再開會接著產生。 */
async function generate(req: GenerateRequest): Promise<void> {
  running.get(req.docKey)?.abort()
  const ctrl = new AbortController()
  running.set(req.docKey, ctrl)

  const variant = await variantOf(req.style)
  const cached = await loadLecture(req.docKey, variant)
  // 網頁內容改過（指紋不同）：舊講稿的段落對不上，重來
  const existing = cached && cached.fingerprint === req.fingerprint ? cached : null
  const cfg = await getLlmConfig()
  const lecture: Lecture = existing ?? {
    docKey: req.docKey,
    title: req.title,
    items: [],
    coveredIds: [],
    complete: false,
    model: FAKE_LLM ? FAKE_MODEL : `${cfg.script.provider}:${cfg.script.model}`,
    updatedAt: new Date().toISOString(),
    fingerprint: req.fingerprint,
    style: req.style,
    variant
  }
  let llm: ResolvedTask | null = null
  if (!FAKE_LLM) {
    try {
      llm = await resolveTask('script')
    } catch (e) {
      send({ docKey: req.docKey, style: req.style, lecture, progress: 0, error: friendlyError(e) })
      return
    }
  }
  let notice: string | undefined

  const covered = new Set(lecture.coveredIds)
  const remaining = req.segments.filter((s) => !covered.has(s.id))
  const chunks = chunkSegments(remaining)
  const total = req.segments.length || 1
  const order = new Map(req.segments.map((s, i) => [s.id, i]))

  const imageCache = new Map<string, PreparedImage | null>()
  const budget = { left: MAX_IMAGES_PER_DOC }
  try {
    for (const chunk of chunks) {
      if (ctrl.signal.aborted) return
      const firstIdx = order.get(chunk[0].id) ?? 0
      const images = await prepareImages(chunk, req.images, imageCache, budget)
      const { items, imagesDropped } = await generateChunk({
        llm,
        title: req.title,
        chunk,
        isFirst: lecture.items.length === 0 && firstIdx === 0,
        previous: req.segments.slice(Math.max(0, firstIdx - 2), firstIdx),
        style: req.style,
        images,
        signal: ctrl.signal
      })
      if (imagesDropped) notice = `「${llm?.task.model}」不能看圖，這次先略過圖片只講文字（換一個能看圖的模型就會講圖）`
      lecture.items.push(...items)
      lecture.items.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0))
      for (const s of chunk) covered.add(s.id)
      lecture.coveredIds = [...covered]
      lecture.complete = covered.size >= req.segments.length
      lecture.updatedAt = new Date().toISOString()
      await saveLecture(lecture)
      send({ docKey: req.docKey, style: req.style, lecture, progress: covered.size / total, notice })
    }
    lecture.complete = true
    await saveLecture(lecture)
    send({ docKey: req.docKey, style: req.style, lecture, progress: 1, notice })
  } catch (e) {
    if (ctrl.signal.aborted) return
    send({ docKey: req.docKey, style: req.style, lecture, progress: covered.size / total, error: `產生講稿失敗：${friendlyError(e, llm?.task.provider, llm?.baseUrl, llm?.task.model)}` })
  } finally {
    if (running.get(req.docKey) === ctrl) running.delete(req.docKey)
  }
}

ipcMain.handle('file:open', async (): Promise<OpenedFile | null> => {
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (r.canceled || !r.filePaths[0]) return null
  const data = await readFile(r.filePaths[0])
  return { name: basename(r.filePaths[0]), data: new Uint8Array(data) }
})
ipcMain.handle('lecture:load', async (_e, docKey: string, style: LectureStyle, fingerprint?: string) => {
  const l = await loadLecture(docKey, await variantOf(style))
  return l && l.fingerprint === fingerprint ? l : null
})
ipcMain.handle('lecture:generate', (_e, req: GenerateRequest) => {
  void generate(req)
})
ipcMain.handle('lecture:cancel', (_e, docKey: string) => {
  running.get(docKey)?.abort()
  running.delete(docKey)
})
ipcMain.handle('ask', async (_e, req: AskRequest) => {
  let llm: ResolvedTask | null = null
  try {
    if (!FAKE_LLM) llm = await resolveTask('ask')
    return await answerQuestion(llm, req)
  } catch (e) {
    throw new Error(friendlyError(e, llm?.task.provider, llm?.baseUrl, llm?.task.model))
  }
})
ipcMain.handle('key:status', () => scriptKeyStatus())

async function llmView(): Promise<LlmSettingsView> {
  const cfg = await getLlmConfig()
  const ids: ProviderId[] = ['anthropic', 'openai', 'gemini', 'compat']
  const sources = await Promise.all(ids.map(async (id) => [id, (await resolveKey(id)).source] as const))
  return { ...cfg, keys: Object.fromEntries(sources) as LlmSettingsView['keys'], fake: FAKE_LLM }
}
ipcMain.handle('llm:get', () => llmView())
ipcMain.handle('llm:set', async (_e, patch: LlmSettingsPatch) => {
  await setLlmConfig(patch)
  return llmView()
})
ipcMain.handle('llm:setKey', async (_e, provider: ProviderId, key: string) => {
  await setProviderKey(provider, key)
  return llmView()
})
ipcMain.handle('llm:test', (_e, which: 'script' | 'ask') => testTask(which))
ipcMain.handle('llm:models', (_e, provider: ProviderId) => listModels(provider))

ipcMain.handle('web:open', (_e, url: string) => web?.open(url))
ipcMain.handle('web:close', () => web?.close())
ipcMain.handle('web:reextract', () => web?.extract())
ipcMain.handle('web:highlight', (_e, id: string | null) => web?.highlight(id))
ipcMain.on('web:bounds', (_e, b: ViewBounds) => web?.setBounds(b))
ipcMain.on('web:visible', (_e, v: boolean) => web?.setVisible(v))

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
