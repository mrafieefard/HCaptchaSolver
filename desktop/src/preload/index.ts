import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

const api = {
  getStatus: (): Promise<{ connected: boolean; busy: boolean }> =>
    ipcRenderer.invoke('worker:getStatus'),
  onTaskStart: (cb: () => void) => ipcRenderer.on('task:start', cb),
  onTaskDone: (cb: () => void) => ipcRenderer.on('task:done', cb),
  onWorkerConnected: (cb: (id: string) => void) =>
    ipcRenderer.on('worker:connected', (_e, id) => cb(id)),
  onWorkerDisconnected: (cb: () => void) => ipcRenderer.on('worker:disconnected', cb)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore
  window.electron = electronAPI
  // @ts-ignore
  window.api = api
}
