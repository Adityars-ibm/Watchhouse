import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Observer, type Mode } from './office/Observer.tsx'
import { Registry } from './registry/Registry.tsx'
import { Runs } from './runs/Runs.tsx'
import { Memory } from './memory/Memory.tsx'
import { Inbox } from './inbox/Inbox.tsx'
import { Rooms } from './rooms/Rooms.tsx'
import { Delivery } from './delivery/Delivery.tsx'
import { Governance } from './governance/Governance.tsx'
import { Research } from './research/Research.tsx'
import { AppHeader, ShellContext } from './ui/AppHeader.tsx'
import {
  OwnerAuthPrompt,
  fixturesEnabled,
  subscribeAuthStatus,
  type AuthStatus,
} from './ui/OwnerAuth.tsx'
import {
  countPendingInboxRequests,
  parseNavState,
  serializeNavSearch,
  type AppTab,
} from './ui/navigation.ts'
import '@fontsource-variable/inter/index.css'
import './style.css'

function App() {
  const initialNav = parseNavState(window.location.search)
  const [activeTab, setActiveTab] = useState<AppTab>(initialNav.tab)
  const [projectId, setProjectId] = useState<string>(initialNav.projectId)
  const [roomId, setRoomId] = useState('')
  const [allowFixtures] = useState(() => fixturesEnabled())
  const [mode, setMode] = useState<Mode>('live')
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking')
  const [probeDone, setProbeDone] = useState(false)
  const [inboxPendingCount, setInboxPendingCount] = useState(0)

  const live = allowFixtures ? mode === 'live' : true
  const onLiveChange = useCallback(
    (next: boolean) => {
      if (!allowFixtures) return
      setMode(next ? 'live' : 'fixture')
    },
    [allowFixtures],
  )

  const syncUrl = useCallback(
    (nextTab: AppTab, nextProjectId: string, replace = false) => {
      const nextSearch = serializeNavSearch(
        { tab: nextTab, projectId: nextProjectId },
        window.location.search,
      )
      if (nextSearch === window.location.search) return
      const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
      if (replace) {
        window.history.replaceState(null, '', nextUrl)
      } else {
        window.history.pushState(null, '', nextUrl)
      }
    },
    [],
  )

  useEffect(() => {
    const handlePopState = () => {
      const next = parseNavState(window.location.search)
      setActiveTab(next.tab)
      setProjectId(next.projectId)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    if (!live || authStatus !== 'signed_in') {
      setInboxPendingCount(0)
      return
    }
    const controller = new AbortController()
    fetch('/api/v1/inbox', {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        if (controller.signal.aborted) return
        if (res.status === 401 || res.status === 403) {
          setInboxPendingCount(0)
          setAuthStatus('signed_out')
          return
        }
        if (!res.ok) return
        const payload: unknown = await res.json().catch(() => null)
        if (controller.signal.aborted || !payload || typeof payload !== 'object')
          return
        const requests = (payload as { requests?: { status: string }[] }).requests
        setInboxPendingCount(countPendingInboxRequests(requests))
      })
      .catch(() => {
        // Non-fatal badge fetch.
      })
    return () => controller.abort()
  }, [live, authStatus, sessionEpoch, activeTab])

  const selectTab = useCallback(
    (nextTab: AppTab) => {
      if (nextTab === 'rooms') setRoomId('')
      setActiveTab(nextTab)
      syncUrl(nextTab, projectId)
    },
    [projectId, syncUrl],
  )

  const handleProjectChange = useCallback(
    (nextProjectId: string) => {
      setProjectId(nextProjectId)
      syncUrl(activeTab, nextProjectId)
    },
    [activeTab, syncUrl],
  )

  const goOffice = useCallback(() => {
    selectTab('office')
  }, [selectTab])

  useEffect(() => {
    return subscribeAuthStatus((next) => {
      setAuthStatus(next)
      setProbeDone(true)
      if (next === 'signed_out') {
        setInboxPendingCount(0)
      }
    })
  }, [])

  const handleSignedIn = useCallback(() => {
    setAuthStatus('signed_in')
    setProbeDone(true)
    setSessionEpoch((n) => n + 1)
  }, [])

  const handleSignedOut = useCallback(() => {
    setAuthStatus('signed_out')
    setProbeDone(true)
    setInboxPendingCount(0)
    setSessionEpoch((n) => n + 1)
  }, [])

  const handleAuthStatusChange = useCallback((next: AuthStatus) => {
    setAuthStatus(next)
    setProbeDone(true)
  }, [])

  const handleAuthProbeDone = useCallback(() => {
    setProbeDone(true)
  }, [])

  let view
  switch (activeTab) {
    case 'registry':
      view = (
        <Registry
          key={`registry-${sessionEpoch}`}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'runs':
      view = (
        <Runs
          key={`runs-${sessionEpoch}`}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'memory':
      view = (
        <Memory
          key={`memory-${projectId}-${sessionEpoch}`}
          initialProject={live ? projectId : undefined}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'inbox':
      view = (
        <Inbox
          key={`inbox-${sessionEpoch}`}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'rooms':
      view = (
        <Rooms
          key={`rooms-${roomId}-${sessionEpoch}`}
          initialRoom={live ? roomId : undefined}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'delivery':
      view = (
        <Delivery
          key={`delivery-${sessionEpoch}`}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'research':
      view = (
        <Research
          key={`research-${sessionEpoch}`}
          openRoom={(id) => {
            setRoomId(id)
            setActiveTab('rooms')
            syncUrl('rooms', projectId)
          }}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'governance':
      view = (
        <Governance
          key={`governance-${projectId}-${sessionEpoch}`}
          initialProject={live ? projectId : undefined}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
          onSignedIn={handleSignedIn}
        />
      )
      break
    case 'office':
    default:
      view = (
        <Observer
          key={`${mode}-${sessionEpoch}`}
          project={live ? projectId : undefined}
          onProject={handleProjectChange}
          visit={(panel, id) => {
            setRoomId(id ?? '')
            setActiveTab(panel)
            syncUrl(panel, projectId)
          }}
          mode={mode}
          source={null}
        />
      )
      break
  }

  const content =
    live && !probeDone ? (
      <main className="observer">
        <p role="status" className="notice row">
          Checking session…
        </p>
      </main>
    ) : live && authStatus === 'signed_out' ? (
      <main className="observer">
        <div className="stack">
          <OwnerAuthPrompt
            title="Sign in to Watchhouse"
            description="Enter your local owner secret to view live workspace data and take actions."
            onSignedIn={handleSignedIn}
          />
        </div>
      </main>
    ) : (
      view
    )

  return (
    <ShellContext.Provider value={true}>
      <AppHeader
        activeTab={activeTab}
        onSelectTab={selectTab}
        projectId={projectId}
        onProjectChange={handleProjectChange}
        live={live}
        onLiveChange={onLiveChange}
        showFixtureSwitcher={allowFixtures}
        inboxPendingCount={live ? inboxPendingCount : 0}
        authStatus={authStatus}
        sessionEpoch={sessionEpoch}
        onAuthStatusChange={handleAuthStatusChange}
        onAuthProbeDone={handleAuthProbeDone}
        onSignedIn={handleSignedIn}
        onSignedOut={handleSignedOut}
      />
      <div className="wh-shell" data-wh-shell="true">
        {content}
      </div>
    </ShellContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
