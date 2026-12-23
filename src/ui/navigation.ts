export const APP_TABS = [
  { id: 'office', label: 'Office' },
  { id: 'registry', label: 'Registry' },
  { id: 'runs', label: 'Runs' },
  { id: 'memory', label: 'Memory' },
  { id: 'inbox', label: 'Needs You' },
  { id: 'rooms', label: 'Rooms' },
  { id: 'delivery', label: 'Delivery' },
  { id: 'research', label: 'Research' },
  { id: 'governance', label: 'Governance' },
] as const

export type AppTab = (typeof APP_TABS)[number]['id']

export type NavState = {
  tab: AppTab
  projectId: string
}

export type NavAttentionCounts = Partial<Record<AppTab, number>>

export function formatNavBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return ''
  return count > 99 ? '99+' : String(Math.floor(count))
}

const APP_TAB_SET = new Set<string>(APP_TABS.map((t) => t.id))
const MAX_PROJECT_ID_LENGTH = 200

const CLOSED_INBOX_STATUSES = new Set(['resolved', 'proceeded_reversible'])

export function isAppTab(value: unknown): value is AppTab {
  return typeof value === 'string' && APP_TAB_SET.has(value)
}

export function sanitizeProjectId(value: string | null | undefined): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_PROJECT_ID_LENGTH) return ''
  return trimmed
}

export function parseNavState(search: string): NavState {
  const raw = search.startsWith('?') ? search.slice(1) : search
  const params = new URLSearchParams(raw)
  const rawTab = params.get('tab')
  const tab: AppTab = isAppTab(rawTab) ? rawTab : 'office'
  const projectId = sanitizeProjectId(params.get('project'))
  return { tab, projectId }
}

export function serializeNavSearch(
  state: NavState,
  currentSearch = '',
): string {
  const rawCurrent = currentSearch.startsWith('?')
    ? currentSearch.slice(1)
    : currentSearch
  const params = new URLSearchParams(rawCurrent)

  const tab: AppTab = isAppTab(state.tab) ? state.tab : 'office'
  if (tab === 'office') {
    params.delete('tab')
  } else {
    params.set('tab', tab)
  }

  const projectId = sanitizeProjectId(state.projectId)
  if (projectId) {
    params.set('project', projectId)
  } else {
    params.delete('project')
  }

  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

export function countPendingInboxRequests(
  requests: readonly { status: string }[] | null | undefined,
): number {
  if (!Array.isArray(requests)) return 0
  let count = 0
  for (const req of requests) {
    if (
      req &&
      typeof req.status === 'string' &&
      !CLOSED_INBOX_STATUSES.has(req.status)
    ) {
      count += 1
    }
  }
  return count
}
