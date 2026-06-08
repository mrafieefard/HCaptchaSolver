import { ElectronAPI } from '@electron-toolkit/preload'

interface WorkerAPI {
  getStatus: () => Promise<{ connected: boolean; busy: boolean }>
  onTaskStart: (cb: () => void) => void
  onTaskDone: (cb: () => void) => void
  onWorkerConnected: (cb: (id: string) => void) => void
  onWorkerDisconnected: (cb: () => void) => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: WorkerAPI
  }
}
