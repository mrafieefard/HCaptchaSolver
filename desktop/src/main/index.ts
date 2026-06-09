import { app, shell, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

import { CaptchaView } from './captcha-view'
import { WorkerClient, TaskPayload } from './worker-ws'

const BACKEND_WS_URL = 'ws://localhost:8000/ws/worker'

let mainWindow: BrowserWindow
let tabCounter = 0
let activeTabId: string | null = null

interface WorkerTab {
  client: WorkerClient
  captchaView: CaptchaView
  busy: boolean
  autoSolver: boolean
}

const workerTabs = new Map<string, WorkerTab>()

function notifyTab(event: 'task:start' | 'task:done', tabId: string): void {
  mainWindow?.webContents.send(event, { tabId })
}

async function handleTask(tabId: string, task: TaskPayload): Promise<void> {
  const tab = workerTabs.get(tabId)
  if (!tab) return

  if (tab.busy) {
    console.warn('[main] tab', tabId, 'received task while busy, ignoring')
    return
  }

  tab.busy = true
  notifyTab('task:start', tabId)
  console.log('[main] tab', tabId, 'solving task', task.task_id, 'for', task.siteurl)

  try {
    await tab.captchaView.show(
      mainWindow,
      task.sitekey,
      task.siteurl,
      task.proxy,
      (token) => {
        console.log('[main] tab', tabId, 'solved task', task.task_id)
        tab.client.sendResult(task.task_id, token)
        tab.busy = false
        notifyTab('task:done', tabId)
      },
      tabId === activeTabId,
      tab.autoSolver
    )
  } catch (err) {
    console.error('[main] captcha error:', err)
    tab.client.sendError(task.task_id, String(err))
    tab.busy = false
    notifyTab('task:done', tabId)
  }
}

function createWorkerTab(): string {
  tabCounter++
  const tabId = `tab-${tabCounter}`
  const captchaView = new CaptchaView()

  const client = new WorkerClient(BACKEND_WS_URL, {
    onConnected: (workerId) => {
      console.log('[main] tab', tabId, 'registered as worker:', workerId)
      mainWindow?.webContents.send('worker:connected', { tabId, workerId })
    },
    onDisconnected: () => {
      mainWindow?.webContents.send('worker:disconnected', { tabId })
      const tab = workerTabs.get(tabId)
      if (tab?.busy) {
        captchaView.cleanup(mainWindow)
        tab.busy = false
        notifyTab('task:done', tabId)
      }
    },
    onTask: (task) => handleTask(tabId, task)
  })

  workerTabs.set(tabId, { client, captchaView, busy: false, autoSolver: false })
  client.connect()
  return tabId
}

function destroyWorkerTab(tabId: string): void {
  const tab = workerTabs.get(tabId)
  if (!tab) return
  if (tab.busy) tab.captchaView.cleanup(mainWindow)
  tab.client.destroy()
  workerTabs.delete(tabId)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 520,
    height: 680,
    show: false,
    resizable: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow.show())

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.hcaptcha-solver')

  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  ipcMain.on('ping', () => console.log('pong'))

  ipcMain.handle('worker:getStatus', () =>
    Array.from(workerTabs.entries()).map(([tabId, tab]) => ({
      tabId,
      connected: tab.client.isRegistered,
      busy: tab.busy
    }))
  )

  ipcMain.handle('worker:add', () => createWorkerTab())

  ipcMain.handle('worker:remove', (_e, tabId: string) => destroyWorkerTab(tabId))

  ipcMain.handle('worker:setAutoSolver', (_e, tabId: string, enabled: boolean) => {
    const tab = workerTabs.get(tabId)
    if (tab) tab.autoSolver = enabled
  })

  ipcMain.handle('worker:setActiveTab', (_e, tabId: string) => {
    const oldTab = activeTabId ? workerTabs.get(activeTabId) : null
    if (oldTab?.captchaView.isShowing) oldTab.captchaView.detachFromWindow(mainWindow)

    activeTabId = tabId

    const newTab = workerTabs.get(tabId)
    if (newTab?.captchaView.isShowing) newTab.captchaView.attachToWindow(mainWindow)
  })

  createWindow()

  const firstTabId = createWorkerTab()
  activeTabId = firstTabId

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    for (const tabId of workerTabs.keys()) destroyWorkerTab(tabId)
    app.quit()
  }
})
