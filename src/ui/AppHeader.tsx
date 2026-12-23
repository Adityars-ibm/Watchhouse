import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, FlaskConical, FolderKanban, Radio } from 'lucide-react'
import { Pixel } from '../office/presentation.tsx'
import { APP_TABS, type AppTab } from './navigation.ts'
import { fixturesEnabled } from './auth.ts'
import { OwnerAuthControl, type AuthStatus } from './OwnerAuth.tsx'

export type ProjectOption = {
  id: string
  name: string
}

/**
 * Set to true when rendered inside `<AppHeader>` shell so sub-panels like `Panel`
 * skip rendering a duplicate brand / back button / autoFocus source switcher.
 */
export const ShellContext = createContext(false)

export function useInsideShell(): boolean {
  return useContext(ShellContext)
}

export type AppHeaderProps = {
  activeTab: AppTab
  onSelectTab: (tab: AppTab) => void
  projectId: string
  onProjectChange: (projectId: string) => void
  /** Optional projects supplied by parent/views; merged with live portfolio projects. */
  projects?: readonly ProjectOption[]
  live: boolean
  onLiveChange: (live: boolean) => void
  /** Whether to show the Fixture preview mode switcher. Defaults to fixturesEnabled(). */
  showFixtureSwitcher?: boolean
  inboxPendingCount?: number
  authStatus: AuthStatus
  sessionEpoch: number
  onAuthStatusChange?: (status: AuthStatus) => void
  onAuthProbeDone?: () => void
  onSignedIn: () => void
  onSignedOut: () => void
}

function parsePortfolioProjects(payload: unknown): ProjectOption[] {
  if (!payload || typeof payload !== 'object') return []
  const raw = (payload as { projects?: unknown }).projects
  if (!Array.isArray(raw)) return []
  const out: ProjectOption[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = (item as { id?: unknown }).id
    const name = (item as { name?: unknown }).name
    if (typeof id === 'string' && id.trim()) {
      out.push({
        id: id.trim(),
        name: typeof name === 'string' && name.trim() ? name.trim() : id.trim(),
      })
    }
  }
  return out
}

export function AppHeader({
  activeTab,
  onSelectTab,
  projectId,
  onProjectChange,
  projects: suppliedProjects,
  live,
  onLiveChange,
  showFixtureSwitcher,
  inboxPendingCount = 0,
  authStatus,
  sessionEpoch,
  onAuthStatusChange,
  onAuthProbeDone,
  onSignedIn,
  onSignedOut,
}: AppHeaderProps) {
  const [liveProjects, setLiveProjects] = useState<ProjectOption[]>([])
  const loadedEpochRef = useRef<number | null>(null)
  const lastRefetchedProjectRef = useRef<string | null>(null)
  const fixturesAllowed = showFixtureSwitcher ?? fixturesEnabled()

  useEffect(() => {
    if (!live || authStatus === 'signed_out') {
      setLiveProjects([])
      loadedEpochRef.current = null
      lastRefetchedProjectRef.current = null
      return
    }
    const refetchKey = projectId ? `${sessionEpoch}:${projectId}` : null
    const alreadyLoaded =
      authStatus === 'signed_in' && loadedEpochRef.current === sessionEpoch
    const missingProject =
      alreadyLoaded &&
      Boolean(projectId) &&
      !liveProjects.some((p) => p.id === projectId) &&
      lastRefetchedProjectRef.current !== refetchKey
    if (alreadyLoaded && !missingProject) {
      return
    }
    if (missingProject) {
      lastRefetchedProjectRef.current = refetchKey
    }
    const controller = new AbortController()
    const probeOfficeFallback = async () => {
      try {
        const officeRes = await fetch('/api/v1/office', {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (controller.signal.aborted) return
        if (officeRes.status === 401 || officeRes.status === 403) {
          loadedEpochRef.current = null
          setLiveProjects([])
          onAuthStatusChange?.('signed_out')
          return
        }
        if (officeRes.ok) {
          loadedEpochRef.current = sessionEpoch
          onAuthStatusChange?.('signed_in')
        }
      } catch {
        // Non-fatal fallback probe error.
      } finally {
        if (!controller.signal.aborted) {
          onAuthProbeDone?.()
        }
      }
    }

    fetch('/api/v1/onboarding/portfolio', {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        if (controller.signal.aborted) return
        if (res.status === 401 || res.status === 403) {
          loadedEpochRef.current = null
          setLiveProjects([])
          onAuthStatusChange?.('signed_out')
          onAuthProbeDone?.()
          return
        }
        if (res.status === 404 || res.status === 503) {
          await probeOfficeFallback()
          return
        }
        if (!res.ok) {
          onAuthProbeDone?.()
          return
        }
        const payload: unknown = await res.json().catch(() => null)
        if (controller.signal.aborted) return
        const parsed = parsePortfolioProjects(payload)
        loadedEpochRef.current = sessionEpoch
        if (projectId && !parsed.some((p) => p.id === projectId)) {
          lastRefetchedProjectRef.current = `${sessionEpoch}:${projectId}`
        }
        setLiveProjects(parsed)
        onAuthStatusChange?.('signed_in')
        onAuthProbeDone?.()
      })
      .catch(() => {
        // Non-fatal: views remain usable even if portfolio isn't reachable.
        if (!controller.signal.aborted) {
          onAuthProbeDone?.()
        }
      })

    return () => controller.abort()
  }, [
    live,
    authStatus,
    sessionEpoch,
    projectId,
    liveProjects,
    onAuthStatusChange,
    onAuthProbeDone,
  ])

  const mergedProjects = useMemo(() => {
    const map = new Map<string, ProjectOption>()
    for (const p of suppliedProjects ?? []) {
      if (p.id && !map.has(p.id)) map.set(p.id, p)
    }
    for (const p of liveProjects) {
      if (p.id && !map.has(p.id)) map.set(p.id, p)
    }
    return Array.from(map.values())
  }, [suppliedProjects, liveProjects])

  const activeProject = mergedProjects.find((p) => p.id === projectId)
  const projectLabel =
    activeProject?.name ?? (projectId ? projectId : 'All projects')

  return (
    <header className="wh-app-header">
      <button
        type="button"
        className="wh-app-brand"
        onClick={() => onSelectTab('office')}
        aria-label="Watchhouse home"
      >
        <Pixel />
        <span>Watchhouse</span>
      </button>

      {mergedProjects.length > 0 && (
        <div className="wh-app-project">
          <FolderKanban aria-hidden="true" />
          <span className="wh-app-project-label" title={projectLabel}>
            {projectLabel}
          </span>
          <ChevronDown aria-hidden="true" />
          <select
            aria-label="Active project"
            value={projectId}
            onChange={(event) => onProjectChange(event.target.value)}
          >
            <option value="">All projects</option>
            {mergedProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <nav className="wh-app-nav" aria-label="Primary navigation">
        {APP_TABS.map((tab) => {
          const active = tab.id === activeTab
          const showBadge = tab.id === 'inbox' && inboxPendingCount > 0
          return (
            <button
              key={tab.id}
              type="button"
              className="wh-app-tab"
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectTab(tab.id)}
            >
              <span>{tab.label}</span>
              {showBadge && (
                <span
                  className="wh-nav-badge"
                  aria-label={`${inboxPendingCount} pending`}
                >
                  {inboxPendingCount}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      <div className="wh-app-controls">
        {fixturesAllowed && (
          <div className={live ? 'wh-app-mode live' : 'wh-app-mode'}>
            {live ? (
              <Radio aria-hidden="true" />
            ) : (
              <FlaskConical aria-hidden="true" />
            )}
            <span>{live ? 'Live' : 'Fixture preview'}</span>
            <ChevronDown aria-hidden="true" />
            <select
              aria-label="Data source"
              value={live ? 'live' : 'fixture'}
              onChange={(event) => onLiveChange(event.target.value === 'live')}
            >
              <option value="live">Live</option>
              <option value="fixture">Fixture preview</option>
            </select>
          </div>
        )}

        <OwnerAuthControl
          status={authStatus}
          onSignedIn={onSignedIn}
          onSignedOut={onSignedOut}
        />
      </div>
    </header>
  )
}
