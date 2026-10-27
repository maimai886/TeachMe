import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AskRequest, GenerateRequest, Lecture, LectureProgress, OpenedFile } from '@shared/types'
import { answerQuestion, chunkSegments, friendlyError, generateChunk, SCRIPT_MODEL } from './claude'
import { loadLecture, resolveApiKey, saveLecture, setSettingsKey } from './store'

let win: BrowserWindow | null = null
const running = new Map<string, AbortController>()

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'TeachMe',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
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
  const existing = await loadLecture(req.docKey)
  const lecture: Lecture = existing ?? {
    docKey: req.docKey,
    title: req.title,
    items: [],
    coveredIds: [],
    complete: false,
    model: SCRIPT_MODEL,
    updatedAt: new Date().toISOString()
  }
  if (!key) {
    send({ docKey: req.docKey, lecture, progress: 0, error: '還沒設定 Claude API 金鑰（右上角「設定」）' })
    return
  }

  const covered = new Set(lecture.coveredIds)
  const remaining = req.segments.filter((s) => !covered.has(s.id))
  const chunks = chunkSegments(remaining)
  const total = req.segments.length || 1
  const order = new Map(req.segments.map((s, i) => [s.id, i]))

  try {
    for (const chunk of chunks) {
      if (ctrl.signal.aborted) return
      const firstIdx = order.get(chunk[0].id) ?? 0
      const items = await generateChunk({
        apiKey: key,
        title: req.title,
        chunk,
        isFirst: lecture.items.length === 0 && firstIdx === 0,
        previous: req.segments.slice(Math.max(0, firstIdx - 2), firstIdx),
        signal: ctrl.signal
      })
      lecture.items.push(...items)
      lecture.items.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0))
      for (const s of chunk) covered.add(s.id)
      lecture.coveredIds = [...covered]
      lecture.complete = covered.size >= req.segments.length
      lecture.updatedAt = new Date().toISOString()
      await saveLecture(lecture)
      send({ docKey: req.docKey, lecture, progress: covered.size / total })
    }
    lecture.complete = true
    await saveLecture(lecture)
    send({ docKey: req.docKey, lecture, progress: 1 })
  } catch (e) {
    if (ctrl.signal.aborted) return
    send({ docKey: req.docKey, lecture, progress: covered.size / total, error: `產生講稿失敗：${friendlyError(e)}` })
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
ipcMain.handle('lecture:load', (_e, docKey: string) => loadLecture(docKey))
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

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
