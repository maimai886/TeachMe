import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AskRequest, GenerateRequest, Lecture, LectureProgress, LectureStyle, OpenedFile, ViewBounds } from '@shared/types'
import { answerQuestion, chunkSegments, friendlyError, generateChunk, SCRIPT_MODEL } from './claude'
import { FAKE_LLM, FAKE_MODEL, loadLecture, resolveApiKey, saveLecture, setSettingsKey } from './store'
import { WebHost } from './web'
import { MAX_IMAGES_PER_DOC, prepareImages, type PreparedImage } from './images'

/** 快取變體：換語氣就是另一份講稿 */
const variantOf = (style: LectureStyle) => style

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

  const { key } = await resolveApiKey()
  const variant = variantOf(req.style)
  const cached = await loadLecture(req.docKey, variant)
  // 網頁內容改過（指紋不同）：舊講稿的段落對不上，重來
  const existing = cached && cached.fingerprint === req.fingerprint ? cached : null
  const lecture: Lecture = existing ?? {
    docKey: req.docKey,
    title: req.title,
    items: [],
    coveredIds: [],
    complete: false,
    model: FAKE_LLM ? FAKE_MODEL : SCRIPT_MODEL,
    updatedAt: new Date().toISOString(),
    fingerprint: req.fingerprint,
    style: req.style,
    variant
  }
  if (!key) {
    send({ docKey: req.docKey, style: req.style, lecture, progress: 0, error: '還沒設定 Claude API 金鑰（右上角「設定」）' })
    return
  }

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
      const items = await generateChunk({
        apiKey: key,
        title: req.title,
        chunk,
        isFirst: lecture.items.length === 0 && firstIdx === 0,
        previous: req.segments.slice(Math.max(0, firstIdx - 2), firstIdx),
        style: req.style,
        images,
        signal: ctrl.signal
      })
      lecture.items.push(...items)
      lecture.items.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0))
      for (const s of chunk) covered.add(s.id)
      lecture.coveredIds = [...covered]
      lecture.complete = covered.size >= req.segments.length
      lecture.updatedAt = new Date().toISOString()
      await saveLecture(lecture)
      send({ docKey: req.docKey, style: req.style, lecture, progress: covered.size / total })
    }
    lecture.complete = true
    await saveLecture(lecture)
    send({ docKey: req.docKey, style: req.style, lecture, progress: 1 })
  } catch (e) {
    if (ctrl.signal.aborted) return
    send({ docKey: req.docKey, style: req.style, lecture, progress: covered.size / total, error: `產生講稿失敗：${friendlyError(e)}` })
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
  const l = await loadLecture(docKey, variantOf(style))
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
  const { key } = await resolveApiKey()
  if (!key) throw new Error('還沒設定 Claude API 金鑰')
  try {
    return await answerQuestion(key, req)
  } catch (e) {
    throw new Error(friendlyError(e))
  }
})
ipcMain.handle('key:status', async () => (await resolveApiKey()).status)
ipcMain.handle('key:set', async (_e, key: string) => {
  await setSettingsKey(key)
  return (await resolveApiKey()).status
})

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
