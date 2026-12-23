import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import {
  Check,
  ChevronDown,
  FlaskConical,
  FolderKanban,
  Radio,
} from 'lucide-react'
import { Pixel } from '../office/presentation.tsx'
import { APP_TABS, formatNavBadgeCount, type AppTab } from './navigation.ts'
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
  inboxCountsByProject?: Record<string, number>
  tabCounts?: Partial<Record<AppTab, number>>
  authStatus: AuthStatus
  sessionEpoch: number
  onAuthStatusChange?: (status: AuthStatus) => void
  onAuthProbeDone?: () => void
  onSignedIn: () => void
  onSignedOut: () => void
}

const UUID_LIKE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function formatProjectName(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim() ?? ''
  if (!trimmed || UUID_LIKE_RE.test(trimmed)) return fallback
  return trimmed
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
      const trimmedId = id.trim()
      const displayName = formatProjectName(
        typeof name === 'string' ? name : undefined,
        'Untitled project',
      )
      out.push({
        id: trimmedId,
        name: displayName,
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
  inboxCountsByProject,
  tabCounts,
  authStatus,
  sessionEpoch,
  onAuthStatusChange,
  onAuthProbeDone,
  onSignedIn,
  onSignedOut,
}: AppHeaderProps) {
  const [liveProjects, setLiveProjects] = useState<ProjectOption[]>([])
  const [portfolioVersion, setPortfolioVersion] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const switcherRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const listboxId = useId()
  const loadedEpochRef = useRef<number | null>(null)
  const loadedPortfolioVersionRef = useRef<number>(0)
  const lastRefetchedProjectRef = useRef<string | null>(null)
  const liveProjectsRef = useRef<ProjectOption[]>(liveProjects)
  const fixturesAllowed = showFixtureSwitcher ?? fixturesEnabled()

  useEffect(() => {
    liveProjectsRef.current = liveProjects
  }, [liveProjects])

  useEffect(() => {
    const onPortfolioChanged = () => setPortfolioVersion((v) => v + 1)
    window.addEventListener('watchhouse:portfolio-changed', onPortfolioChanged)
    return () => {
      window.removeEventListener('watchhouse:portfolio-changed', onPortfolioChanged)
    }
  }, [])

  useEffect(() => {
    const clearLiveProjects = () => {
      liveProjectsRef.current = []
      setLiveProjects((prev) => (prev.length === 0 ? prev : []))
    }
    if (!live || authStatus === 'signed_out') {
      clearLiveProjects()
      loadedEpochRef.current = null
      loadedPortfolioVersionRef.current = portfolioVersion
      lastRefetchedProjectRef.current = null
      return
    }
    const versionChanged = loadedPortfolioVersionRef.current !== portfolioVersion
    const refetchKey = projectId ? `${sessionEpoch}:${projectId}` : null
    const alreadyLoaded =
      authStatus === 'signed_in' &&
      loadedEpochRef.current === sessionEpoch &&
      !versionChanged
    const missingProject =
      alreadyLoaded &&
      Boolean(projectId) &&
      !liveProjectsRef.current.some((p) => p.id === projectId) &&
      lastRefetchedProjectRef.current !== refetchKey
    if (alreadyLoaded && !missingProject) {
      return
    }
    if (missingProject) {
      lastRefetchedProjectRef.current = refetchKey
    }
    if (versionChanged) {
      loadedPortfolioVersionRef.current = portfolioVersion
      lastRefetchedProjectRef.current = null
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
          clearLiveProjects()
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
          clearLiveProjects()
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
        liveProjectsRef.current = parsed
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
    portfolioVersion,
    projectId,
    onAuthStatusChange,
    onAuthProbeDone,
  ])

  const mergedProjects = useMemo(() => {
    const map = new Map<string, ProjectOption>()
    for (const p of suppliedProjects ?? []) {
      if (p.id && !map.has(p.id)) {
        map.set(p.id, {
          id: p.id,
          name: formatProjectName(p.name, 'Untitled project'),
        })
      }
    }
    for (const p of liveProjects) {
      if (p.id && !map.has(p.id)) map.set(p.id, p)
    }
    return Array.from(map.values())
  }, [suppliedProjects, liveProjects])

  const hasProjects = mergedProjects.length > 0
  const activeProject = mergedProjects.find((p) => p.id === projectId)
  const projectLabel = !hasProjects
    ? 'No projects'
    : projectId
      ? formatProjectName(activeProject?.name, 'Selected project')
      : 'All projects'

  const menuOptions = useMemo(
    () => [
      { id: '', name: 'All projects' },
      ...mergedProjects.map((p) => ({ id: p.id, name: p.name })),
    ],
    [mergedProjects],
  )

  const totalPendingAcrossProjects = useMemo(() => {
    if (!inboxCountsByProject) return inboxPendingCount
    let sum = 0
    for (const count of Object.values(inboxCountsByProject)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        sum += count
      }
    }
    return sum > 0 ? sum : inboxPendingCount
  }, [inboxCountsByProject, inboxPendingCount])

  const otherProjectPendingCount = useMemo(() => {
    if (!projectId || !inboxCountsByProject) return 0
    let sum = 0
    for (const [id, count] of Object.entries(inboxCountsByProject)) {
      if (
        id !== projectId &&
        typeof count === 'number' &&
        Number.isFinite(count) &&
        count > 0
      ) {
        sum += count
      }
    }
    return sum
  }, [projectId, inboxCountsByProject])

  const closeMenu = useCallback((returnFocus = false) => {
    setMenuOpen(false)
    if (returnFocus) {
      triggerRef.current?.focus()
    }
  }, [])

  const selectOption = useCallback(
    (nextId: string) => {
      onProjectChange(nextId)
      setMenuOpen(false)
      triggerRef.current?.focus()
    },
    [onProjectChange],
  )

  // Close popover on click outside or Escape
  useEffect(() => {
    if (!menuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (switcherRef.current && target && !switcherRef.current.contains(target)) {
        setMenuOpen(false)
      }
    }
    const handleDocumentKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu(true)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleDocumentKey)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleDocumentKey)
    }
  }, [menuOpen, closeMenu])

  // Close menu if project list empties
  useEffect(() => {
    if (menuOpen && mergedProjects.length === 0) {
      setMenuOpen(false)
    }
  }, [menuOpen, mergedProjects.length])

  // Focus the highlighted option when menu opens or highlighted index moves
  useEffect(() => {
    if (!menuOpen) return
    const btn = optionRefs.current[highlightedIndex]
    btn?.focus()
  }, [menuOpen, highlightedIndex])

  const openMenuAt = useCallback(
    (index?: number) => {
      if (!hasProjects) return
      const selectedIdx = menuOptions.findIndex((o) => o.id === projectId)
      const fallbackIdx = selectedIdx >= 0 ? selectedIdx : 0
      const targetIdx =
        index !== undefined
          ? Math.max(0, Math.min(menuOptions.length - 1, index))
          : fallbackIdx
      setHighlightedIndex(targetIdx)
      setMenuOpen(true)
    },
    [hasProjects, menuOptions, projectId],
  )

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      openMenuAt()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      openMenuAt(menuOptions.length - 1)
    } else if (event.key === 'Escape' && menuOpen) {
      event.preventDefault()
      closeMenu(true)
    }
  }

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = menuOptions.length
    if (count === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setHighlightedIndex((idx) => (idx + 1) % count)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlightedIndex((idx) => (idx - 1 + count) % count)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setHighlightedIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setHighlightedIndex(count - 1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const option = menuOptions[highlightedIndex]
      if (option) selectOption(option.id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu(true)
    } else if (event.key === 'Tab') {
      setMenuOpen(false)
    }
  }

  const badgeTitle =
    otherProjectPendingCount > 0
      ? `${projectLabel} · ${otherProjectPendingCount} waiting in other ${otherProjectPendingCount === 1 ? 'project' : 'projects'}`
      : projectLabel

  return (
    <header
      className="wh-app-header"
      data-tab-count={APP_TABS.length}
    >
      <button
        type="button"
        className="wh-app-brand"
        onClick={() => onSelectTab('office')}
        aria-label="Watchhouse home"
      >
        <Pixel />
        <span>Watchhouse</span>
      </button>

      <div className="wh-project-switcher" ref={switcherRef}>
        <button
          ref={triggerRef}
          type="button"
          className={
            'wh-project-trigger' +
            (!hasProjects ? ' empty' : menuOpen ? ' open' : '')
          }
          disabled={!hasProjects}
          aria-label={
            !hasProjects
              ? 'No projects available'
              : `Active project: ${projectLabel}${otherProjectPendingCount > 0 ? `. ${otherProjectPendingCount} Needs You items waiting in other projects` : ''}`
          }
          aria-haspopup="listbox"
          aria-expanded={hasProjects && menuOpen}
          aria-controls={hasProjects && menuOpen ? listboxId : undefined}
          title={hasProjects ? badgeTitle : 'No projects'}
          onClick={() => {
            if (!hasProjects) return
            if (menuOpen) closeMenu(false)
            else openMenuAt()
          }}
          onKeyDown={handleTriggerKeyDown}
        >
          <FolderKanban
            className="wh-project-trigger-icon"
            aria-hidden="true"
          />
          <span className="wh-project-trigger-label">{projectLabel}</span>
          {hasProjects && otherProjectPendingCount > 0 && (
            <span
              className="wh-project-attention-dot"
              aria-hidden="true"
            />
          )}
          <ChevronDown
            className="wh-project-trigger-chevron"
            aria-hidden="true"
          />
        </button>

        {hasProjects && menuOpen && (
          <div
            id={listboxId}
            className="wh-project-menu"
            role="listbox"
            aria-label="Switch project"
            onKeyDown={handleMenuKeyDown}
          >
            {menuOptions.map((option, index) => {
              const isSelected = option.id === projectId
              const isAll = option.id === ''
              const count = isAll
                ? totalPendingAcrossProjects
                : (inboxCountsByProject?.[option.id] ?? 0)
              return (
                <button
                  key={option.id || '__all__'}
                  ref={(el) => {
                    optionRefs.current[index] = el
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={highlightedIndex === index ? 0 : -1}
                  className={
                    'wh-project-item' +
                    (isSelected ? ' selected' : '') +
                    (isAll ? ' all' : '')
                  }
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onClick={() => selectOption(option.id)}
                >
                  <span className="wh-project-item-check" aria-hidden="true">
                    {isSelected && <Check />}
                  </span>
                  <span className="wh-project-item-name" title={option.name}>
                    {option.name}
                  </span>
                  {count > 0 && (
                    <span
                      className="wh-project-badge"
                      aria-label={`${count} waiting`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <nav className="wh-app-nav" aria-label="Primary navigation">
        {APP_TABS.map((tab) => {
          const active = tab.id === activeTab
          const badgeCount =
            tabCounts?.[tab.id] ?? (tab.id === 'inbox' ? inboxPendingCount : 0)
          const showBadge = badgeCount > 0
          return (
            <button
              key={tab.id}
              type="button"
              className="wh-app-tab"
              aria-current={active ? 'page' : undefined}
              title={
                showBadge
                  ? `${tab.label} · ${badgeCount} needing attention`
                  : undefined
              }
              onClick={() => onSelectTab(tab.id)}
            >
              <span>{tab.label}</span>
              {showBadge && (
                <span
                  className="wh-nav-badge"
                  aria-label={`${badgeCount} needing attention`}
                >
                  {formatNavBadgeCount(badgeCount)}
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
