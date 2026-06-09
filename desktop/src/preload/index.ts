import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

const api = {
  getAllStatus: (): Promise<{ tabId: string; connected: boolean; busy: boolean }[]> =>
    ipcRenderer.invoke('worker:getStatus'),
  addWorker: (): Promise<string> =>
    ipcRenderer.invoke('worker:add'),
  removeWorker: (tabId: string): Promise<void> =>
    ipcRenderer.invoke('worker:remove', tabId),
  setActiveTab: (tabId: string): Promise<void> =>
    ipcRenderer.invoke('worker:setActiveTab', tabId),
  setAutoSolver: (tabId: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('worker:setAutoSolver', tabId, enabled),
  onTaskStart: (cb: (tabId: string) => void) =>
    ipcRenderer.on('task:start', (_e, { tabId }) => cb(tabId)),
  onTaskDone: (cb: (tabId: string) => void) =>
    ipcRenderer.on('task:done', (_e, { tabId }) => cb(tabId)),
  onWorkerConnected: (cb: (tabId: string, workerId: string) => void) =>
    ipcRenderer.on('worker:connected', (_e, { tabId, workerId }) => cb(tabId, workerId)),
  onWorkerDisconnected: (cb: (tabId: string) => void) =>
    ipcRenderer.on('worker:disconnected', (_e, { tabId }) => cb(tabId))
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
