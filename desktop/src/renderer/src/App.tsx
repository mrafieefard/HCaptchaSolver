import { useEffect, useState } from 'react'

type Status = 'disconnected' | 'waiting' | 'solving'

export default function App(): React.JSX.Element {
  const [status, setStatus] = useState<Status>('disconnected')

  useEffect(() => {
    // Query current state immediately on mount — no race with IPC events
    window.api.getStatus().then(({ connected, busy }) => {
      if (busy) setStatus('solving')
      else if (connected) setStatus('waiting')
    })

    window.api.onWorkerConnected(() => setStatus('waiting'))
    window.api.onWorkerDisconnected(() => setStatus('disconnected'))
    window.api.onTaskStart(() => setStatus('solving'))
    window.api.onTaskDone(() => setStatus('waiting'))
  }, [])

  return (
    <div className="container">
      <div className={`dot ${status}`} />
      <p className="label">{LABELS[status]}</p>
    </div>
  )
}

const LABELS: Record<Status, string> = {
  disconnected: 'Connecting to server...',
  waiting: 'Waiting for task...',
  solving: 'Solving captcha...'
}
