import { useEffect, useRef, useState } from 'react'

type Status = 'disconnected' | 'waiting' | 'solving'

interface Tab {
  id: string
  name: string
  status: Status
  autoSolver: boolean
}

function statusFromFlags(connected: boolean, busy: boolean): Status {
  if (busy) return 'solving'
  if (connected) return 'waiting'
  return 'disconnected'
}

export default function App(): React.JSX.Element {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const nextTabNum = useRef(2)

  useEffect(() => {
    window.api.getAllStatus().then((statuses) => {
      const initial = statuses.map((s, i) => ({
        id: s.tabId,
        name: `Solver Tab ${i + 1}`,
        status: statusFromFlags(s.connected, s.busy),
        autoSolver: false
      }))
      nextTabNum.current = initial.length + 1
      setTabs(initial)
      if (initial.length > 0) {
        setActiveTabId(initial[0].id)
        window.api.setActiveTab(initial[0].id)
      }
    })

    window.api.onWorkerConnected((tabId) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, status: 'waiting' } : t)))
    })
    window.api.onWorkerDisconnected((tabId) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, status: 'disconnected' } : t)))
    })
    window.api.onTaskStart((tabId) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, status: 'solving' } : t)))
    })
    window.api.onTaskDone((tabId) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, status: 'waiting' } : t)))
    })
  }, [])

  const addTab = async (): Promise<void> => {
    const tabId = await window.api.addWorker()
    const name = `Solver Tab ${nextTabNum.current++}`
    setTabs((prev) => [...prev, { id: tabId, name, status: 'disconnected', autoSolver: false }])
    setActiveTabId(tabId)
  }

  const removeTab = async (id: string): Promise<void> => {
    await window.api.removeWorker(id)
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id)
      if (activeTabId === id && next.length > 0) {
        setActiveTabId(next[next.length - 1].id)
      }
      return next
    })
  }

  const startEdit = (tab: Tab): void => {
    setEditingTabId(tab.id)
    setEditValue(tab.name)
  }

  const commitEdit = (): void => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === editingTabId ? { ...t, name: editValue.trim() || t.name } : t
      )
    )
    setEditingTabId(null)
  }

  const toggleAutoSolver = (id: string): void => {
    setTabs((prev) => {
      const next = prev.map((t) => (t.id === id ? { ...t, autoSolver: !t.autoSolver } : t))
      const updated = next.find((t) => t.id === id)
      if (updated) window.api.setAutoSolver(id, updated.autoSolver)
      return next
    })
  }

  const activeTab = tabs.find((t) => t.id === activeTabId)

  return (
    <div className="app">
      <div className="tab-bar">
        <div className="tab-list">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`tab ${tab.id === activeTabId ? 'active' : ''}`}
              onClick={() => {
                setActiveTabId(tab.id)
                window.api.setActiveTab(tab.id)
              }}
            >
              <span className={`tab-dot ${tab.status}`} />
              {editingTabId === tab.id ? (
                <input
                  className="tab-name-input"
                  value={editValue}
                  autoFocus
                  onChange={(e) => setEditValue(e.target.value)}
                  onBlur={commitEdit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitEdit()
                    if (e.key === 'Escape') setEditingTabId(null)
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span
                  className="tab-name"
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    startEdit(tab)
                  }}
                >
                  {tab.name}
                </span>
              )}
              {tabs.length > 1 && (
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    removeTab(tab.id)
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
        <button className="tab-add" onClick={addTab}>+</button>
      </div>

      <div className="content">
        {activeTab && (
          <>
            <div className={`dot ${activeTab.status}`} />
            <p className="label">{LABELS[activeTab.status]}</p>
          </>
        )}
      </div>

      <div className="bottom-bar">
        <span className="bottom-bar-label">Auto Solver</span>
        <button
          className={`switch ${activeTab?.autoSolver ? 'on' : ''}`}
          onClick={() => activeTab && toggleAutoSolver(activeTab.id)}
          disabled={!activeTab}
          role="switch"
          aria-checked={activeTab?.autoSolver ?? false}
        >
          <span className="switch-thumb" />
        </button>
      </div>
    </div>
  )
}

const LABELS: Record<Status, string> = {
  disconnected: 'Connecting to server...',
  waiting: 'Waiting for task...',
  solving: 'Solving captcha...'
}
