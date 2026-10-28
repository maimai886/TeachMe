import { contextBridge, ipcRenderer } from 'electron'
import type { LectureProgress, TeachMeApi, WebState } from '@shared/types'

const api: TeachMeApi = {
  openFile: () => ipcRenderer.invoke('file:open'),
  loadLecture: (docKey, options, fingerprint) => ipcRenderer.invoke('lecture:load', docKey, options, fingerprint),
  generateLecture: (req) => ipcRenderer.invoke('lecture:generate', req),
  cancelGenerate: (docKey) => ipcRenderer.invoke('lecture:cancel', docKey),
  onLectureProgress: (cb) => {
    const listener = (_e: unknown, p: LectureProgress) => cb(p)
    ipcRenderer.on('lecture:progress', listener)
    return () => ipcRenderer.removeListener('lecture:progress', listener)
  },
  ask: (req) => ipcRenderer.invoke('ask', req),
  getKeyStatus: () => ipcRenderer.invoke('key:status'),
  llm: {
    get: () => ipcRenderer.invoke('llm:get'),
    set: (patch) => ipcRenderer.invoke('llm:set', patch),
    setKey: (provider, key) => ipcRenderer.invoke('llm:setKey', provider, key),
    test: (task) => ipcRenderer.invoke('llm:test', task),
    models: (provider) => ipcRenderer.invoke('llm:models', provider)
  },
  web: {
    open: (url) => ipcRenderer.invoke('web:open', url),
    close: () => ipcRenderer.invoke('web:close'),
    reextract: () => ipcRenderer.invoke('web:reextract'),
    highlight: (id) => ipcRenderer.invoke('web:highlight', id),
    setBounds: (b) => ipcRenderer.send('web:bounds', b),
    setVisible: (v) => ipcRenderer.send('web:visible', v),
    onState: (cb) => {
      const listener = (_e: unknown, s: WebState) => cb(s)
      ipcRenderer.on('web:state', listener)
      return () => ipcRenderer.removeListener('web:state', listener)
    }
  }
}

contextBridge.exposeInMainWorld('teachme', api)
