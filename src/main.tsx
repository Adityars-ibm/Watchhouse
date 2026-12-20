import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Observer, SourceSwitcher, type Mode } from './office/Observer.tsx'
import { Registry } from './registry/Registry.tsx'
import { Runs } from './runs/Runs.tsx'
import { Memory } from './memory/Memory.tsx'
import { Inbox } from './inbox/Inbox.tsx'
import { Rooms } from './rooms/Rooms.tsx'
import { Delivery } from './delivery/Delivery.tsx'
import { Research } from './research/Research.tsx'
import '@fontsource-variable/inter/index.css'
import './style.css'

type PanelName =
  | 'registry'
  | 'runs'
  | 'memory'
  | 'inbox'
  | 'rooms'
  | 'delivery'
  | 'research'
  | null

function App() {
  const [projectId, setProjectId] = useState('')
  const [roomId, setRoomId] = useState('')
  const [panel, showPanel] = useState<PanelName>(null)
  const [mode, setMode] = useState<Mode>('live')
  const sourceInput = useRef<HTMLSelectElement>(null)
  const previousMode = useRef(mode)
  useLayoutEffect(() => {
    if (previousMode.current !== mode) sourceInput.current?.focus()
    previousMode.current = mode
  }, [mode])

  const live = mode === 'live'
  const onLiveChange = (next: boolean) => setMode(next ? 'live' : 'fixture')

  if (panel === 'registry')
    return (
      <Registry
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'runs')
    return (
      <Runs
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'memory')
    return (
      <Memory
        initialProject={live ? projectId : undefined}
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'inbox')
    return (
      <Inbox
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'rooms')
    return (
      <Rooms
        initialRoom={live ? roomId : undefined}
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'delivery')
    return (
      <Delivery
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )
  if (panel === 'research')
    return (
      <Research
        openRoom={(id) => {
          setRoomId(id)
          showPanel('rooms')
        }}
        back={() => showPanel(null)}
        live={live}
        onLiveChange={onLiveChange}
      />
    )

  const panelEntries = (
    <div className="panel-entries">
      <button
        className="btn registry-entry"
        onClick={() => showPanel('registry')}
      >
        Registry
      </button>
      <button className="btn" onClick={() => showPanel('runs')}>
        Runs
      </button>
      <button className="btn" onClick={() => showPanel('memory')}>
        Memory
      </button>
      <button className="btn" onClick={() => showPanel('inbox')}>
        Needs You
      </button>
      <button
        className="btn"
        onClick={() => {
          setRoomId('')
          showPanel('rooms')
        }}
      >
        Rooms
      </button>
      <button className="btn" onClick={() => showPanel('delivery')}>
        Delivery
      </button>
      <button className="btn" onClick={() => showPanel('research')}>
        Research
      </button>
    </div>
  )

  return (
    <Observer
      key={mode}
      project={live ? projectId : undefined}
      onProject={setProjectId}
      visit={(panel, id) => {
        setRoomId(id ?? '')
        showPanel(panel)
      }}
      mode={mode}
      source={
        <>
          <SourceSwitcher inputRef={sourceInput} mode={mode} change={setMode} />
          {panelEntries}
        </>
      }
    />
  )
}

createRoot(document.getElementById('root')!).render(<App />)
