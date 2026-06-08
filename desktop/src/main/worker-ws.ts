export interface TaskPayload {
  task_id: string
  sitekey: string
  siteurl: string
  proxy: string
}

export interface WorkerEvents {
  onConnected: (workerId: string) => void
  onDisconnected: () => void
  onTask: (task: TaskPayload) => void
}

const RECONNECT_DELAY_MS = 3000

export class WorkerClient {
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private destroyed = false
  private _registered = false
  private _workerId: string | null = null

  get isRegistered(): boolean { return this._registered }
  get workerId(): string | null { return this._workerId }

  constructor(
    private readonly url: string,
    private readonly events: WorkerEvents
  ) {}

  connect(): void {
    if (this.destroyed) return

    try {
      this.ws = new WebSocket(this.url)
    } catch (err) {
      console.error('[worker-ws] failed to create socket:', err)
      this.scheduleReconnect()
      return
    }

    this.ws.onopen = () => {
      console.log('[worker-ws] connected, registering')
      this.send({ type: 'register' })
    }

    this.ws.onmessage = (event) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(event.data as string)
      } catch {
        return
      }

      if (msg.type === 'registered') {
        this._registered = true
        this._workerId = msg.worker_id as string
        this.events.onConnected(this._workerId)
      } else if (msg.type === 'task') {
        this.events.onTask(msg as unknown as TaskPayload)
      }
    }

    this.ws.onclose = () => {
      this._registered = false
      this._workerId = null
      console.log('[worker-ws] disconnected')
      this.events.onDisconnected()
      this.scheduleReconnect()
    }

    this.ws.onerror = (err) => {
      console.error('[worker-ws] error:', err)
    }
  }

  sendResult(taskId: string, token: string): void {
    this.send({ type: 'result', task_id: taskId, token })
  }

  sendError(taskId: string, message: string): void {
    this.send({ type: 'error', task_id: taskId, message })
  }

  destroy(): void {
    this.destroyed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.ws?.close()
  }

  private send(payload: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload))
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed) return
    this.reconnectTimer = setTimeout(() => this.connect(), RECONNECT_DELAY_MS)
  }
}
