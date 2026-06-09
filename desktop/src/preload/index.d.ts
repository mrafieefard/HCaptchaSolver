import { ElectronAPI } from '@electron-toolkit/preload'

interface TabStatus {
  tabId: string
  connected: boolean
  busy: boolean
}

interface WorkerAPI {
  getAllStatus: () => Promise<TabStatus[]>
  addWorker: () => Promise<string>
  removeWorker: (tabId: string) => Promise<void>
  setActiveTab: (tabId: string) => Promise<void>
  setAutoSolver: (tabId: string, enabled: boolean) => Promise<void>
  onTaskStart: (cb: (tabId: string) => void) => void
  onTaskDone: (cb: (tabId: string) => void) => void
  onWorkerConnected: (cb: (tabId: string, workerId: string) => void) => void
  onWorkerDisconnected: (cb: (tabId: string) => void) => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: WorkerAPI
  }
}
