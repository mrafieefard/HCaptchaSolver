import { app, shell, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

import { CaptchaView } from './captcha-view'
import { WorkerClient } from './worker-ws'

const BACKEND_WS_URL = 'ws://localhost:8000/ws/worker'

let mainWindow: BrowserWindow
let workerClient: WorkerClient

const captchaView = new CaptchaView()
let busy = false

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

function notify(event: 'task:start' | 'task:done'): void {
  mainWindow?.webContents.send(event)
}

async function handleTask(task: {
  task_id: string
  sitekey: string
  siteurl: string
  proxy: string
}): Promise<void> {
  if (busy) {
    console.warn('[main] received task while busy, ignoring')
    return
  }

  busy = true
  notify('task:start')
  console.log('[main] solving task', task.task_id, 'for', task.siteurl)

  try {
    await captchaView.show(mainWindow, task.sitekey, task.siteurl, task.proxy, (token) => {
      console.log('[main] solved task', task.task_id)
      workerClient.sendResult(task.task_id, token)
      busy = false
      notify('task:done')
    })
  } catch (err) {
    console.error('[main] captcha error:', err)
    workerClient.sendError(task.task_id, String(err))
    busy = false
    notify('task:done')
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.hcaptcha-solver')

  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  ipcMain.on('ping', () => console.log('pong'))

  // Renderer calls this on mount to get the current state,
  // avoiding the race between IPC events and React's useEffect registration
  ipcMain.handle('worker:getStatus', () => ({
    connected: workerClient?.isRegistered ?? false,
    busy
  }))

  createWindow()

  workerClient = new WorkerClient(BACKEND_WS_URL, {
    onConnected: (id) => {
      console.log('[main] registered as worker:', id)
      mainWindow?.webContents.send('worker:connected', id)
    },
    onDisconnected: () => {
      mainWindow?.webContents.send('worker:disconnected')
      if (busy) {
        captchaView.cleanup(mainWindow)
        busy = false
        notify('task:done')
      }
    },
    onTask: handleTask
  })

  workerClient.connect()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    workerClient?.destroy()
    app.quit()
  }
})
