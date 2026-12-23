import { useCallback, useEffect, useRef, useState } from 'react'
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
import { AppFooter } from './ui/AppFooter.tsx'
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
  type NavAttentionCounts,
} from './ui/navigation.ts'
import '@fontsource-variable/inter/index.css'
import './style.css'

function computeInboxCounts(
  requests:
    | readonly { projectId?: unknown; status: string }[]
    | null
    | undefined,
): { total: number; byProject: Record<string, number> } {
  const total = countPendingInboxRequests(requests)
  const byProject: Record<string, number> = {}
  if (!Array.isArray(requests)) return { total, byProject }
  for (const req of requests) {
    if (
      req &&
      typeof req.projectId === 'string' &&
      req.projectId.trim() &&
      typeof req.status === 'string' &&
      countPendingInboxRequests([req]) > 0
    ) {
      const pid = req.projectId.trim()
      byProject[pid] = (byProject[pid] ?? 0) + 1
    }
  }
  return { total, byProject }
}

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
  const [inboxCountsByProject, setInboxCountsByProject] = useState<
    Record<string, number>
  >({})
  const [tabCounts, setTabCounts] = useState<NavAttentionCounts>({})
  const [inboxRefreshEpoch, setInboxRefreshEpoch] = useState(0)
  const lastReportedInboxCountRef = useRef<number | null>(null)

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
      setInboxCountsByProject({})
      setTabCounts({})
      return
    }
    let activeController: AbortController | null = null
    const fetchAttention = () => {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      const qs = projectId
        ? `?projectId=${encodeURIComponent(projectId)}`
        : ''
      fetch(`/api/v1/nav/attention${qs}`, {
        signal: controller.signal,
        cache: 'no-store',
      })
        .then(async (res) => {
          if (controller.signal.aborted) return
          if (res.status === 401 || res.status === 403) {
            setInboxPendingCount(0)
            setInboxCountsByProject({})
            setTabCounts({})
            setAuthStatus('signed_out')
            return
          }
          if (!res.ok) return
          const payload: unknown = await res.json().catch(() => null)
          if (
            controller.signal.aborted ||
            !payload ||
            typeof payload !== 'object'
          ) {
            return
          }
          const parsed = payload as {
            counts?: Partial<Record<AppTab, unknown>>
            inboxByProject?: Record<string, unknown>
          }
          const nextCounts: NavAttentionCounts = {}
          if (parsed.counts && typeof parsed.counts === 'object') {
            for (const [k, v] of Object.entries(parsed.counts)) {
              if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
                nextCounts[k as AppTab] = Math.floor(v)
              }
            }
          }
          const nextByProject: Record<string, number> = {}
          if (
            parsed.inboxByProject &&
            typeof parsed.inboxByProject === 'object'
          ) {
            for (const [k, v] of Object.entries(parsed.inboxByProject)) {
              if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
                nextByProject[k] = Math.floor(v)
              }
            }
          }
          setTabCounts(nextCounts)
          setInboxCountsByProject(nextByProject)
          setInboxPendingCount(
            Object.values(nextByProject).reduce((sum, n) => sum + n, 0),
          )
        })
        .catch(() => {
          // Non-fatal badge fetch.
        })
    }
    fetchAttention()
    const timer = window.setInterval(fetchAttention, 10_000)
    return () => {
      window.clearInterval(timer)
      activeController?.abort()
    }
  }, [live, authStatus, sessionEpoch, activeTab, projectId, inboxRefreshEpoch])

  const handleInboxPendingCountChange = useCallback(
    (count: number) => {
      if (!projectId) {
        setInboxPendingCount(count)
      }
      if (lastReportedInboxCountRef.current !== count) {
        lastReportedInboxCountRef.current = count
        setInboxRefreshEpoch((n) => n + 1)
      }
    },
    [projectId],
  )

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
        setInboxCountsByProject({})
        lastReportedInboxCountRef.current = null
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
    setInboxCountsByProject({})
    lastReportedInboxCountRef.current = null
    setSessionEpoch((n) => n + 1)
  }, [])

  const handleAuthStatusChange = useCallback((next: AuthStatus) => {
    setAuthStatus(next)
    setProbeDone(true)
  }, [])

  const handleAuthProbeDone = useCallback(() => {
    setProbeDone(true)
  }, [])

  const scopedProjectId = live ? projectId : undefined
  const displayedInboxPendingCount = !live
    ? 0
    : projectId
      ? (inboxCountsByProject[projectId] ?? 0)
      : inboxPendingCount

  let view
  switch (activeTab) {
    case 'registry':
      view = (
        <Registry
          key={`registry-${projectId}-${sessionEpoch}`}
          projectId={scopedProjectId}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'runs':
      view = (
        <Runs
          key={`runs-${projectId}-${sessionEpoch}`}
          projectId={scopedProjectId}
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
          initialProject={scopedProjectId}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'inbox':
      view = (
        <Inbox
          key={`inbox-${projectId}-${sessionEpoch}`}
          projectId={scopedProjectId}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
          onPendingCountChange={handleInboxPendingCountChange}
        />
      )
      break
    case 'rooms':
      view = (
        <Rooms
          key={`rooms-${projectId}-${roomId}-${sessionEpoch}`}
          initialRoom={live ? roomId : undefined}
          projectId={scopedProjectId}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'delivery':
      view = (
        <Delivery
          key={`delivery-${projectId}-${sessionEpoch}`}
          projectId={scopedProjectId}
          back={goOffice}
          live={live}
          onLiveChange={onLiveChange}
        />
      )
      break
    case 'research':
      view = (
        <Research
          key={`research-${projectId}-${sessionEpoch}`}
          projectId={scopedProjectId}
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
          project={scopedProjectId}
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
        inboxPendingCount={displayedInboxPendingCount}
        inboxCountsByProject={live ? inboxCountsByProject : undefined}
        tabCounts={live ? tabCounts : undefined}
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
      <AppFooter />
    </ShellContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
