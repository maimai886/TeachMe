import { contextBridge, ipcRenderer } from 'electron'
import type { LectureProgress, TeachMeApi } from '@shared/types'

const api: TeachMeApi = {
  openFile: () => ipcRenderer.invoke('file:open'),
  loadLecture: (docKey) => ipcRenderer.invoke('lecture:load', docKey),
  generateLecture: (req) => ipcRenderer.invoke('lecture:generate', req),
  cancelGenerate: (docKey) => ipcRenderer.invoke('lecture:cancel', docKey),
  onLectureProgress: (cb) => {
    const listener = (_e: unknown, p: LectureProgress) => cb(p)
    ipcRenderer.on('lecture:progress', listener)
    return () => ipcRenderer.removeListener('lecture:progress', listener)
  },
  ask: (req) => ipcRenderer.invoke('ask', req),
  getKeyStatus: () => ipcRenderer.invoke('key:status'),
  setApiKey: (key) => ipcRenderer.invoke('key:set', key)
}

contextBridge.exposeInMainWorld('teachme', api)
