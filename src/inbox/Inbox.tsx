import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock3,
  ExternalLink,
  Inbox as InboxIcon,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Timer,
} from 'lucide-react'
import {
  inboxFixture,
  verificationFailedFixture,
  expiredHighRiskFixture,
  duplicateReplyReceiptFixture,
  reversibleFallbackFixture,
} from '../../contracts/inbox-fixtures.ts'
import type {
  OwnerInboxRequest,
  DecisionOption,
  OwnerInboxSnapshot,
  InboxDecisionReceipt,
  ReplyInboxRequest,
} from '../../contracts/inbox-v1.ts'
import { Dialog } from '../office/presentation.tsx'
import { Panel } from '../memory/Panel.tsx'
import { ApiError, apiJson } from '../memory/shared.ts'
import { registryClient } from '../registry/client.ts'
import {
  cleanDoublePunctuation,
  replaceBindingIds,
  truncateWordBoundary,
} from '../ui/format.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import { parseNavState } from '../ui/navigation.ts'
import {
  canReply,
  canVerify,
  inboxCounts,
  validateInboxSnapshot,
} from './validation.ts'
import { simulateInbox } from './preview.ts'

const fixtures: Record<string, () => OwnerInboxSnapshot> = {
  'Waiting for owner': inboxFixture,
  'Verification failed': verificationFailedFixture,
  'Expired high risk': expiredHighRiskFixture,
  'Duplicate reply': duplicateReplyReceiptFixture,
  'Reversible fallback': reversibleFallbackFixture,
}
const endpoint = '/api/v1/inbox'

const statusLabels: Record<OwnerInboxRequest['status'], string> = {
  waiting_owner: 'Waiting for owner',
  verification_pending: 'Verification pending',
  verification_failed: 'Verification failed',
  expired_parked: 'Expired · parked',
  resolved: 'Resolved',
  proceeded_reversible: 'Reversible fallback applied',
}

const shortStatusLabels: Record<OwnerInboxRequest['status'], string> = {
  waiting_owner: 'Waiting',
  verification_pending: 'Verifying',
  verification_failed: 'Check failed',
  expired_parked: 'Parked',
  resolved: 'Resolved',
  proceeded_reversible: 'Fallback',
}

const riskCategoryHelp: Record<OwnerInboxRequest['riskCategory'], string> = {
  credential:
    'Requires updating a credential or access token in the provider portal. Secrets are never collected in Watchhouse.',
  production:
    'Changes affecting a live production release or environment. Never auto-approved on timeout.',
  spending:
    'Requests extra budget or token capacity above the project cap. Never auto-approved on timeout.',
  security:
    'Touches permissions, isolation, or security boundaries. Requires explicit owner review.',
  irreversible:
    'Cannot be cleanly undone once executed. Remains parked until explicitly authorized.',
  reversible_assumption:
    'Low-risk choice that can safely use a pre-authorized default if an owner and revisit date are recorded.',
}

const priorityHelp: Record<OwnerInboxRequest['priority'], string> = {
  critical:
    'Blocks a critical path or live release gate. Escalated until resolved or explicitly parked.',
  high: 'Blocks active project work with a near-term deadline. Review before dependent tasks stall.',
  normal: 'Standard owner decision that does not endanger live production.',
  low: 'Optional or easily reversible preference with minimal urgency.',
}

const priorityRank: Record<OwnerInboxRequest['priority'], number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

function isActionableStatus(status: OwnerInboxRequest['status']): boolean {
  return status !== 'resolved' && status !== 'proceeded_reversible'
}

function statusSortRank(status: OwnerInboxRequest['status']): number {
  switch (status) {
    case 'verification_failed':
      return 0
    case 'expired_parked':
      return 1
    case 'waiting_owner':
      return 2
    case 'verification_pending':
      return 3
    case 'resolved':
    case 'proceeded_reversible':
      return 4
  }
}

function sortRequests(requests: OwnerInboxRequest[]): OwnerInboxRequest[] {
  return [...requests].sort((a, b) => {
    const groupDiff =
      (isActionableStatus(a.status) ? 0 : 1) -
      (isActionableStatus(b.status) ? 0 : 1)
    if (groupDiff !== 0) return groupDiff
    const pDiff = priorityRank[a.priority] - priorityRank[b.priority]
    if (pDiff !== 0) return pDiff
    const sDiff = statusSortRank(a.status) - statusSortRank(b.status)
    if (sDiff !== 0) return sDiff
    const dDiff = Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt)
    if (Number.isFinite(dDiff) && dDiff !== 0) return dDiff
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  })
}

function statusDotClass(status: OwnerInboxRequest['status']): string {
  if (status === 'verification_failed' || status === 'expired_parked') {
    return 'danger'
  }
  if (status === 'waiting_owner' || status === 'verification_pending') {
    return 'waiting'
  }
  return 'resolved'
}

function statusToneClass(status: OwnerInboxRequest['status']): string {
  if (status === 'verification_failed' || status === 'expired_parked') {
    return 'inbox-danger'
  }
  if (status === 'resolved' || status === 'proceeded_reversible') {
    return 'inbox-good'
  }
  return 'inbox-gold'
}

function isApprovalOption(option: DecisionOption): boolean {
  if (option.requiresOwnerAuth) return true
  return /\b(approve|authorize|confirm|accept)\b/i.test(option.label)
}

function extractSpendEstimates(request: OwnerInboxRequest): string[] {
  if (request.riskCategory !== 'spending') return []
  const text = [
    request.title,
    request.whatIsBlocked,
    request.exactDecision,
    ...request.options.map((o) => o.consequence),
  ].join(' · ')
  const matches = [
    ...(text.match(/[+-]?\$[\d,]+(?:\.\d{1,2})?/g) ?? []),
    ...(text.match(/\b\d[\d,]*(?:\.\d+)?\s*[kKmM]?\s*token(?:\s+cap)?s?\b/gi) ??
      []),
  ]
  return [...new Set(matches.map((m) => m.trim()))]
}

function decisionButtonLabel(
  decision: Decision,
  live: boolean,
  note: string,
): string {
  if (!decision.option) {
    return live ? 'Run verification' : 'Preview verification'
  }
  const hasNote = note.trim().length > 0
  if (isApprovalOption(decision.option)) {
    if (live) return hasNote ? 'Approve & send note' : 'Approve'
    return hasNote ? 'Preview approve & note' : 'Preview approve'
  }
  return live ? 'Send decision' : 'Preview decision'
}

function extractMatchedAgents(
  request: OwnerInboxRequest,
  receipts: InboxDecisionReceipt[],
  agentNames: Map<string, string>,
): string[] {
  if (agentNames.size === 0) return []
  const found = new Set<string>()
  const corpus = [
    request.title,
    request.whatIsBlocked,
    request.exactDecision,
    ...request.whatWasTried,
    ...request.parallelWorkContinuing,
    request.fallbackOwner ?? '',
    ...receipts.map((rec) => `${rec.actor} ${rec.summary}`),
  ].join(' ')
  for (const [id, name] of agentNames.entries()) {
    if (id.startsWith('binding-') && corpus.includes(id)) {
      found.add(name)
    }
  }
  return [...found]
}

type StatusFilter =
  | 'all'
  | 'waiting'
  | 'verification_failed'
  | 'expired_parked'
  | 'resolved'

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'verification_failed', label: 'Verification failed' },
  { id: 'expired_parked', label: 'Expired / parked' },
  { id: 'resolved', label: 'Resolved' },
]

function matchesStatusFilter(
  status: OwnerInboxRequest['status'],
  filter: StatusFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'waiting':
      return status === 'waiting_owner' || status === 'verification_pending'
    case 'verification_failed':
      return status === 'verification_failed'
    case 'expired_parked':
      return status === 'expired_parked'
    case 'resolved':
      return status === 'resolved' || status === 'proceeded_reversible'
  }
}

function countPendingForBadge(requests: OwnerInboxRequest[]): number {
  return requests.filter(
    (r) =>
      r.status === 'waiting_owner' ||
      r.status === 'verification_pending' ||
      r.status === 'verification_failed' ||
      r.status === 'expired_parked',
  ).length
}

type Decision = { request: OwnerInboxRequest; option?: DecisionOption }

export function Inbox({
  back,
  projectId,
  live: controlledLive,
  onLiveChange,
  onPendingCountChange,
}: {
  back: () => void
  projectId?: string
  live?: boolean
  onLiveChange?: (live: boolean) => void
  onPendingCountChange?: (count: number) => void
}) {
  const [localLive, setLocalLive] = useState(false)
  const live = controlledLive ?? localLive
  const setLive = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, setScenario] = useState(Object.keys(fixtures)[0])
  return (
    <Panel
      back={back}
      title="Needs You"
      sourceLabel="Inbox"
      liveLabel="Live inbox"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(fixtures)}
      scenario={scenario}
      onScenario={setScenario}
      subtitle={
        live
          ? 'Review owner decisions and check dependencies before work resumes.'
          : 'Preview decisions and checks offline. No reply leaves this page.'
      }
    >
      <Queue
        key={live ? 'live' : scenario}
        live={live}
        projectId={projectId}
        fixture={fixtures[scenario]}
        onPendingCountChange={onPendingCountChange}
      />
    </Panel>
  )
}

function Queue({
  live,
  projectId,
  fixture,
  onPendingCountChange,
}: {
  live: boolean
  projectId?: string
  fixture: () => OwnerInboxSnapshot
  onPendingCountChange?: (count: number) => void
}) {
  const [data, setData] = useState<OwnerInboxSnapshot | null>(() =>
    live ? null : fixture(),
  )
  const [busy, setBusy] = useState(false)
  const [authRequired, setAuthRequired] = useState(false)
  const [error, setError] = useState('')
  const [decision, setDecision] = useState<Decision | null>(null)
  const [dialogNote, setDialogNote] = useState('')
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({})
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [projectFilter, setProjectFilter] = useState(() => {
    if (!live) return ''
    return projectId !== undefined
      ? projectId
      : parseNavState(window.location.search).projectId
  })
  const [priorityFilter, setPriorityFilter] = useState<
    OwnerInboxRequest['priority'] | 'all'
  >('all')
  const [selectedId, setSelectedId] = useState<string>('')
  const [mobileShowDetail, setMobileShowDetail] = useState(false)
  const current = useRef<AbortController | null>(null)
  const retryKeys = useRef(new Map<string, string>())
  const prevPropProjectId = useRef<string | undefined>(projectId)
  const [focus, setFocus] = useState('')
  const [agentNames, setAgentNames] = useState<Map<string, string>>(
    () => new Map(),
  )

  const strictlyScoped = live && Boolean(projectId)
  const activeProjectId = strictlyScoped ? projectId! : projectFilter

  useEffect(() => {
    if (!live || projectId === undefined) return
    if (prevPropProjectId.current === projectId) return
    prevPropProjectId.current = projectId
    setProjectFilter(projectId)
    setSelectedId('')
    setMobileShowDetail(false)
    setDecision(null)
    setDialogNote('')
  }, [live, projectId])

  useEffect(() => {
    if (!live || projectId !== undefined) return
    const handlePop = () => {
      const next = parseNavState(window.location.search).projectId
      setProjectFilter(next)
      setSelectedId('')
      setMobileShowDetail(false)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [live, projectId])

  useEffect(() => {
    if (focus) {
      document.getElementById('inbox-' + focus)?.focus()
      setFocus('')
    }
  }, [focus])

  useEffect(() => {
    if (!live || authRequired) return
    const controller = new AbortController()
    void registryClient(controller.signal)
      .load()
      .then((snap) => {
        if (controller.signal.aborted) return
        const profiles = new Map(snap.profiles.map((p) => [p.id, p.name]))
        const discovered = new Map(
          snap.discoveredAgents.map((a) => [a.damAgentId, a.displayLabel]),
        )
        const next = new Map<string, string>()
        for (const b of snap.bindings) {
          const name = profiles.get(b.profileId) ?? discovered.get(b.damAgentId)
          if (name) {
            next.set(b.bindingId, name)
            next.set(b.damAgentId, name)
          }
        }
        setAgentNames(next)
      })
      .catch(() => {
        // Non-fatal: fall back to raw IDs if registry lookup fails.
      })
    return () => controller.abort()
  }, [live, authRequired])

  function notifyCount(snapshot: OwnerInboxSnapshot, filterProjectId = activeProjectId) {
    if (live && onPendingCountChange) {
      const relevant = filterProjectId
        ? snapshot.requests.filter((r) => r.projectId === filterProjectId)
        : snapshot.requests
      onPendingCountChange(countPendingForBadge(relevant))
    }
  }

  useEffect(() => {
    if (!live || !data || !onPendingCountChange) return
    const relevant = activeProjectId
      ? data.requests.filter((r) => r.projectId === activeProjectId)
      : data.requests
    onPendingCountChange(countPendingForBadge(relevant))
  }, [live, data, activeProjectId, onPendingCountChange])

  function openDecision(next: Decision) {
    setDialogNote(next.option ? (draftNotes[next.request.id] ?? '') : '')
    setDecision(next)
  }

  function closeDecision() {
    setDecision(null)
    setDialogNote('')
  }

  async function update(intent?: Decision, rationale = '') {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setBusy(true)
    setError('')
    setAuthRequired(false)
    setDecision(null)
    setDialogNote('')
    try {
      if (intent) {
        const { request, option } = intent
        const key = JSON.stringify([request.id, request.updatedAt, option?.id])
        const action = option ? 'reply' : 'verify'
        let body: ReplyInboxRequest | undefined
        if (option) {
          const idempotencyKey =
            retryKeys.current.get(key) ?? crypto.randomUUID()
          retryKeys.current.set(key, idempotencyKey)
          body = {
            optionId: option.id,
            note: rationale.trim(),
            idempotencyKey,
          }
        }
        if (!live) {
          if (!data) throw new Error()
          const next = simulateInbox(data, request.id, action, body)
          if (!next) throw new Error()
          setData(next)
          setSelectedId(request.id)
          if (option) {
            setDraftNotes((prev) => {
              const copy = { ...prev }
              delete copy[request.id]
              return copy
            })
          }
          setFocus(request.id)
          return
        }
        await apiJson(
          endpoint + '/' + encodeURIComponent(request.id) + '/' + action,
          signal,
          body ?? {},
        )
        if (signal.aborted) return
        if (option) {
          setDraftNotes((prev) => {
            const copy = { ...prev }
            delete copy[request.id]
            return copy
          })
        }
      }
      if (!live) {
        retryKeys.current.clear()
        setDraftNotes({})
        setData(fixture())
        return
      }
      // Only a fresh server projection can say whether a reply passed verification.
      const next = await apiJson(endpoint, signal)
      if (signal.aborted) return
      if (!validateInboxSnapshot(next, 'live')) throw new Error()
      setData(next)
      notifyCount(next)
      if (intent) {
        setSelectedId(intent.request.id)
        setFocus(intent.request.id)
      }
    } catch (err) {
      if (signal.aborted) return
      setData(null)
      if (err instanceof ApiError && [401, 403].includes(err.status)) {
        retryKeys.current.clear()
        setAuthRequired(err.status === 401)
        setError(err.message)
      } else {
        setError(
          intent
            ? 'Could not confirm the outcome. Refresh to check before retrying.'
            : 'Could not load a valid inbox. Please try again.',
        )
      }
    } finally {
      if (!signal.aborted) {
        current.current = null
        setBusy(false)
      }
    }
  }

  useEffect(() => {
    if (live) void update()
    return () => {
      current.current?.abort()
      current.current = null
    }
  }, [live])

  const projectOptions = useMemo(
    () =>
      data
        ? [
            ...new Map(
              data.requests.map((r) => [r.projectId, r.projectName]),
            ).entries(),
          ].sort((a, b) => a[1].localeCompare(b[1]))
        : [],
    [data],
  )

  const scopedRequests = useMemo(() => {
    if (!data) return []
    return activeProjectId
      ? data.requests.filter((r) => r.projectId === activeProjectId)
      : data.requests
  }, [data, activeProjectId])

  const scopedRequestIds = useMemo(
    () => new Set(scopedRequests.map((r) => r.id)),
    [scopedRequests],
  )

  const scopedReceipts = useMemo(() => {
    if (!data) return []
    return activeProjectId
      ? data.receipts.filter((rec) => scopedRequestIds.has(rec.requestId))
      : data.receipts
  }, [data, activeProjectId, scopedRequestIds])

  const scopedDigest = useMemo<OwnerInboxSnapshot['digest'] | null>(() => {
    if (!data) return null
    if (!activeProjectId) return data.digest
    const counts = inboxCounts(scopedRequests)
    return {
      ...counts,
      ordinaryBlockedCount: 0,
    }
  }, [data, activeProjectId, scopedRequests])

  const filteredRequests = useMemo(() => {
    return sortRequests(
      scopedRequests.filter(
        (r) =>
          matchesStatusFilter(r.status, statusFilter) &&
          (priorityFilter === 'all' || r.priority === priorityFilter),
      ),
    )
  }, [scopedRequests, statusFilter, priorityFilter])

  const actionableItems = useMemo(
    () => filteredRequests.filter((r) => isActionableStatus(r.status)),
    [filteredRequests],
  )
  const resolvedItems = useMemo(
    () => filteredRequests.filter((r) => !isActionableStatus(r.status)),
    [filteredRequests],
  )

  useEffect(() => {
    if (filteredRequests.length === 0) {
      if (selectedId) setSelectedId('')
      return
    }
    const stillVisible = filteredRequests.some((r) => r.id === selectedId)
    if (!stillVisible) {
      // Filtered list is already sorted with actionable Waiting items first.
      const preferred =
        filteredRequests.find((r) => isActionableStatus(r.status)) ??
        filteredRequests[0]
      setSelectedId(preferred.id)
    }
  }, [filteredRequests, selectedId])

  const selectedRequest =
    filteredRequests.find((r) => r.id === selectedId) ?? null
  const hasFilters = Boolean(
    statusFilter !== 'all' ||
      (!strictlyScoped && projectFilter) ||
      priorityFilter !== 'all',
  )
  const requestById = useMemo(
    () => new Map(scopedRequests.map((r) => [r.id, r])),
    [scopedRequests],
  )

  function handleSelectRow(id: string) {
    setSelectedId(id)
    setMobileShowDetail(true)
  }

  function handleRowKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const nextIndex =
      event.key === 'ArrowDown'
        ? Math.min(filteredRequests.length - 1, index + 1)
        : Math.max(0, index - 1)
    const target = filteredRequests[nextIndex]
    if (!target) return
    setSelectedId(target.id)
    document.getElementById('inbox-row-' + target.id)?.focus()
  }

  function changeStatusFilter(next: StatusFilter) {
    setStatusFilter(next)
    setMobileShowDetail(false)
  }

  const fmt = (value: string) =>
    cleanDoublePunctuation(replaceBindingIds(value, agentNames))

  return (
    <div className="inbox-queue">
      <div className="inbox-toolbar">
        <span role="status">
          {busy ? (
            'Updating inbox…'
          ) : data ? (
            <>
              <InboxIcon aria-hidden="true" /> Snapshot{' '}
              <Timestamp value={data.snapshotAt} />
            </>
          ) : null}
          <HelpTip
            label="About Needs You escalation rules"
            align="left"
            content="Only decisions that require explicit owner input appear here. High-risk items (production, credentials, spending, security, irreversible) never auto-approve on timeout. Ordinary blocked items are resolved by agents without interrupting you."
          />
        </span>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void update()}
        >
          <RefreshCw aria-hidden="true" />
          {live ? 'Refresh' : 'Reset preview'}
        </button>
      </div>

      {error && !authRequired && (
        <div role="alert" className="notice">
          {error}
        </div>
      )}

      {live && authRequired && (
        <OwnerAuthPrompt
          title="Sign in to view Needs You"
          description="Enter your local owner secret to review pending approvals and verify blocked dependencies."
          onSignedIn={() => {
            setAuthRequired(false)
            void update()
          }}
        />
      )}

      {data && scopedDigest && (
        <>
          <Digest digest={scopedDigest} scoped={Boolean(activeProjectId)} />

          {scopedRequests.length > 0 && (
            <div className="inbox-filterbar">
              <div
                className="rooms-kind-filters"
                role="group"
                aria-label="Filter requests by status"
              >
                {STATUS_FILTERS.map((f) => {
                  const count = scopedRequests.filter(
                    (r) =>
                      matchesStatusFilter(r.status, f.id) &&
                      (priorityFilter === 'all' ||
                        r.priority === priorityFilter),
                  ).length
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className="rooms-pill"
                      aria-pressed={statusFilter === f.id}
                      onClick={() => changeStatusFilter(f.id)}
                    >
                      {f.label} ({count})
                    </button>
                  )
                })}
              </div>

              <div className="inbox-filter-selects">
                {!strictlyScoped && projectOptions.length > 0 && (
                  <select
                    aria-label="Filter requests by project"
                    value={projectFilter}
                    onChange={(e) => {
                      setProjectFilter(e.target.value)
                      setMobileShowDetail(false)
                    }}
                  >
                    <option value="">All projects</option>
                    {projectOptions.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label="Filter requests by priority"
                  value={priorityFilter}
                  onChange={(e) => {
                    setPriorityFilter(
                      e.target.value as OwnerInboxRequest['priority'] | 'all',
                    )
                    setMobileShowDetail(false)
                  }}
                >
                  <option value="all">All priorities</option>
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                  <option value="low">Low</option>
                </select>
                {hasFilters && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setStatusFilter('all')
                      if (!strictlyScoped) setProjectFilter('')
                      setPriorityFilter('all')
                      setMobileShowDetail(false)
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          )}

          {scopedRequests.length === 0 && (
            <p className="empty">
              {activeProjectId
                ? 'No owner requests for this project.'
                : 'No owner requests.'}
            </p>
          )}
          {scopedRequests.length > 0 && filteredRequests.length === 0 && (
            <p className="empty">No owner requests match the current filters.</p>
          )}

          {filteredRequests.length > 0 && (
            <div
              className={
                mobileShowDetail ? 'inbox-split has-mobile-detail' : 'inbox-split'
              }
            >
              <aside className="inbox-sidebar" aria-label="Requests list">
                <div className="inbox-sidebar-head">
                  <span>
                    {filteredRequests.length}{' '}
                    {filteredRequests.length === 1 ? 'request' : 'requests'}
                  </span>
                  {actionableItems.length > 0 && (
                    <span className="inbox-gold">
                      {actionableItems.length} needs action
                    </span>
                  )}
                </div>

                <div
                  className="inbox-sidebar-list"
                  role="listbox"
                  aria-label="Owner inbox requests"
                >
                  {actionableItems.length > 0 && resolvedItems.length > 0 && (
                    <div className="inbox-group-label" role="presentation">
                      Waiting &amp; active ({actionableItems.length})
                    </div>
                  )}

                  {actionableItems.map((request) => {
                    const idx = filteredRequests.findIndex(
                      (r) => r.id === request.id,
                    )
                    return (
                      <SidebarRow
                        key={request.id}
                        request={request}
                        selected={request.id === selectedRequest?.id}
                        titleText={fmt(resolveDisplayTitle(request))}
                        onSelect={() => handleSelectRow(request.id)}
                        onKeyDown={(e) => handleRowKeyDown(e, idx)}
                      />
                    )
                  })}

                  {resolvedItems.length > 0 && actionableItems.length > 0 && (
                    <div className="inbox-group-label" role="presentation">
                      Resolved ({resolvedItems.length})
                    </div>
                  )}

                  {resolvedItems.map((request) => {
                    const idx = filteredRequests.findIndex(
                      (r) => r.id === request.id,
                    )
                    return (
                      <SidebarRow
                        key={request.id}
                        request={request}
                        selected={request.id === selectedRequest?.id}
                        titleText={fmt(resolveDisplayTitle(request))}
                        onSelect={() => handleSelectRow(request.id)}
                        onKeyDown={(e) => handleRowKeyDown(e, idx)}
                      />
                    )
                  })}
                </div>
              </aside>

              <section
                className="inbox-reader"
                aria-label="Selected request details"
              >
                <button
                  type="button"
                  className="btn inbox-back"
                  onClick={() => setMobileShowDetail(false)}
                >
                  <ArrowLeft aria-hidden="true" />
                  Back to inbox
                </button>

                {selectedRequest ? (
                  <ReaderPane
                    request={selectedRequest}
                    choose={openDecision}
                    busy={busy}
                    agentNames={agentNames}
                    receipts={scopedReceipts.filter(
                      (rec) => rec.requestId === selectedRequest.id,
                    )}
                    note={draftNotes[selectedRequest.id] ?? ''}
                    onNoteChange={(value) =>
                      setDraftNotes((prev) => ({
                        ...prev,
                        [selectedRequest.id]: value,
                      }))
                    }
                  />
                ) : (
                  <div className="inbox-reader-empty">
                    <InboxIcon aria-hidden="true" />
                    <p>Select a request from the list to inspect and respond.</p>
                  </div>
                )}
              </section>
            </div>
          )}

          {scopedReceipts.length > 0 && (
            <details className="inbox-card inbox-receipts-drawer">
              <summary className="inbox-receipts-summary">
                <ReceiptText aria-hidden="true" />
                <span>Resolved receipts ({scopedReceipts.length})</span>
              </summary>
              <div className="inbox-receipts-grid">
                {scopedReceipts.map((rec) => {
                  const req = requestById.get(rec.requestId)
                  const optionLabel = req?.options.find(
                    (o) => o.id === rec.optionId,
                  )?.label
                  return (
                    <div className="inbox-receipt" key={rec.receiptId}>
                      <strong>
                        <ReceiptText aria-hidden="true" />{' '}
                        {fmt(req?.title ?? rec.requestId)} ·{' '}
                        <Timestamp value={rec.recordedAt} />
                      </strong>
                      <p>
                        {replaceBindingIds(rec.actor, agentNames)}
                        {optionLabel ? ` · ${optionLabel}` : ''} ·{' '}
                        <code>{rec.receiptId}</code>
                      </p>
                      <p>{fmt(rec.summary)}</p>
                      {rec.resumeCommandId ? (
                        <strong className="inbox-good">
                          <CheckCircle2 aria-hidden="true" /> Work resumed once
                        </strong>
                      ) : (
                        <small>No resume dispatched</small>
                      )}
                    </div>
                  )
                })}
              </div>
            </details>
          )}
        </>
      )}

      {decision && (
        <Dialog
          title={decision.option ? 'Review decision' : 'Verify dependency'}
          close={closeDecision}
        >
          <div>
            <small>{decision.request.projectName}</small>
            <h3 className="inbox-dialog-title">
              {fmt(decision.request.title)}
            </h3>
          </div>
          {decision.option ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="inbox-dialog-option">
                <strong>{decision.option.label}</strong>
                <p>{decision.option.consequence}</p>
                {decision.option.requiresOwnerAuth && (
                  <strong className="inbox-gold">
                    Requires explicit owner authorization
                  </strong>
                )}
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span>Owner rationale (optional)</span>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={dialogNote}
                  onChange={(e) => setDialogNote(e.target.value)}
                  placeholder="Add context or conditions for this decision…"
                  disabled={busy}
                />
                <small className="field-hint">
                  Recorded alongside your decision receipt. Never include API
                  keys, tokens, or secrets.
                </small>
              </label>
            </div>
          ) : (
            <p>{fmt(decision.request.verification.description)}</p>
          )}
          <div className="notice">
            {live
              ? 'Dependent work can resume only after successful verification.'
              : 'Fixture preview only. No live changes or external checks.'}
          </div>
          <div className="row spread">
            <button type="button" className="btn" onClick={closeDecision}>
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void update(decision, dialogNote)}
            >
              {decisionButtonLabel(decision, live, dialogNote)}
              <ArrowUpRight aria-hidden="true" />
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function Digest({
  digest: d,
  scoped = false,
}: {
  digest: OwnerInboxSnapshot['digest']
  scoped?: boolean
}) {
  return (
    <div className="inbox-digest" aria-live="polite">
      <div>
        <h2>
          Action queue{' '}
          <HelpTip
            label="About the action queue"
            align="left"
            content="Waiting requests need an owner decision. Failed checks stay open until re-verified. Expired high-risk requests stay parked and escalated."
          />
        </h2>
        <div className="inbox-stats">
          <span>
            <b className="inbox-gold">{d.waitingOwnerCount}</b>Waiting
          </span>
          <span>
            <b>{d.verificationFailedCount}</b>Failed checks
          </span>
          <span>
            <b>{d.expiredParkedCount}</b>Expired &amp; parked
          </span>
        </div>
      </div>
      <div>
        <h2>Ordinary blocked</h2>
        <span>
          {scoped ? (
            <>Scoped to project</>
          ) : (
            <>
              <b>{d.ordinaryBlockedCount}</b>No owner action
            </>
          )}
        </span>
      </div>
    </div>
  )
}

function resolveDisplayTitle(request: OwnerInboxRequest): string {
  const raw = request.title
  const sep = ' · '
  const idx = raw.indexOf(sep)
  if (idx > 0 && raw.startsWith('Approve ')) {
    const prefix = raw.slice(0, idx + sep.length)
    const part = raw.slice(idx + sep.length)
    if (part.length === 80) {
      const marker = ' for '
      const mIdx = request.exactDecision.indexOf(marker)
      if (mIdx >= 0) {
        const checkIdx = request.exactDecision.indexOf(
          '? Check: ',
          mIdx + marker.length,
        )
        const qIdx =
          checkIdx >= 0
            ? checkIdx
            : request.exactDecision.endsWith('?')
              ? request.exactDecision.length - 1
              : -1
        if (qIdx > mIdx + marker.length) {
          const fullGoal = request.exactDecision.slice(
            mIdx + marker.length,
            qIdx,
          )
          if (fullGoal.startsWith(part) && fullGoal.length > part.length) {
            return prefix + fullGoal
          }
        }
      }
    }
  }
  return raw
}

function SidebarRow({
  request: r,
  selected,
  titleText,
  onSelect,
  onKeyDown,
}: {
  request: OwnerInboxRequest
  selected: boolean
  titleText: string
  onSelect: () => void
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void
}) {
  const actionable = isActionableStatus(r.status)
  const truncated = truncateWordBoundary(titleText, 72)
  const classes = ['inbox-row']
  if (selected) classes.push('selected')
  if (actionable) classes.push('waiting')

  return (
    <button
      id={'inbox-row-' + r.id}
      type="button"
      role="option"
      aria-selected={selected}
      className={classes.join(' ')}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <span
        className={'inbox-row-dot ' + statusDotClass(r.status)}
        aria-hidden="true"
      />
      <div className="inbox-row-body">
        <div className="inbox-row-top">
          <span className="inbox-project-chip">{r.projectName}</span>
          <span className="inbox-row-time">
            <Timestamp value={r.updatedAt} />
          </span>
        </div>
        <div className="inbox-row-title" title={titleText}>
          {truncated.text}
        </div>
        <div className="inbox-row-tags">
          <span className={'inbox-priority ' + r.priority}>{r.priority}</span>
          <span className="inbox-risk-chip">
            {r.riskCategory.replaceAll('_', ' ')}
          </span>
          <span className={'inbox-status-pill ' + statusToneClass(r.status)}>
            {shortStatusLabels[r.status]}
          </span>
        </div>
      </div>
    </button>
  )
}

function ReaderPane({
  request: r,
  choose,
  busy,
  agentNames,
  receipts,
  note,
  onNoteChange,
}: {
  request: OwnerInboxRequest
  choose: (d: Decision) => void
  busy: boolean
  agentNames: Map<string, string>
  receipts: InboxDecisionReceipt[]
  note: string
  onNoteChange: (value: string) => void
}) {
  const fmt = (value: string) =>
    cleanDoublePunctuation(replaceBindingIds(value, agentNames))
  const check = r.verification
  const closed = r.status === 'resolved' || r.status === 'proceeded_reversible'
  const failure = r.status === 'verification_failed'
  const parked = r.status === 'expired_parked'
  const spendEstimates = extractSpendEstimates(r)
  const matchedAgents = extractMatchedAgents(r, receipts, agentNames)
  const riskLabel = r.riskCategory.replaceAll('_', ' ')

  const fullTitle = fmt(resolveDisplayTitle(r))
  const displayTitle = truncateWordBoundary(fullTitle, 110)

  return (
    <article className="inbox-reader-card" aria-labelledby={'inbox-' + r.id}>
      <header className="inbox-reader-head">
        <div className="inbox-meta">
          <span className="inbox-project-chip">{r.projectName}</span>
          <span className="inbox-badge-wrap">
            <strong className={'inbox-priority ' + r.priority}>
              {r.priority}
            </strong>
            <HelpTip
              label={`About ${r.priority} urgency`}
              align="left"
              content={priorityHelp[r.priority]}
            />
          </span>
          <span className="inbox-badge-wrap">
            <span className="inbox-risk-chip">{riskLabel}</span>
            <HelpTip
              label={`About ${riskLabel} risk`}
              align="left"
              content={riskCategoryHelp[r.riskCategory]}
            />
          </span>
          <span className="inbox-effort">
            <Timer aria-hidden="true" />
            {r.effortEstimate}
          </span>
          <b className={'inbox-status-pill ' + statusToneClass(r.status)}>
            {statusLabels[r.status]}
          </b>
        </div>

        <h2
          tabIndex={-1}
          id={'inbox-' + r.id}
          className="inbox-reader-title"
          title={displayTitle.truncated ? fullTitle : undefined}
        >
          {displayTitle.text}
        </h2>

        <div className="inbox-reader-submeta">
          <span className="inbox-meta-item">
            <Clock3 aria-hidden="true" />
            Deadline <Timestamp value={r.deadlineAt} />
            <HelpTip
              label="About expiry and reversible fallback"
              content="Missing a deadline never grants consent on high-risk actions — requests remain parked and escalated. Only low-risk reversible assumptions may use a pre-authorized fallback with an owner and revisit date."
            />
          </span>
          <span className="inbox-meta-item">
            Updated <Timestamp value={r.updatedAt} />
          </span>
          {matchedAgents.length > 0 && (
            <span className="inbox-meta-item">
              Agents: <strong>{matchedAgents.join(', ')}</strong>
            </span>
          )}
        </div>
      </header>

      {spendEstimates.length > 0 && (
        <div
          className="inbox-estimate"
          aria-label="Estimated spend or token impact"
        >
          <strong>Estimate:</strong>
          <span>{spendEstimates.join(' · ')}</span>
        </div>
      )}

      {(failure || parked) && (
        <div className="inbox-warning">
          <AlertTriangle aria-hidden="true" />
          {failure
            ? 'Verification failed — still open. Blocked work cannot resume until a check passes.'
            : 'Escalated — deadline elapsed. Timeout never grants consent on high-risk requests.'}
        </div>
      )}

      {r.preAuthorizedReversibleFallback && (
        <div className="inbox-fallback">
          <strong>Pre-authorized reversible fallback</strong>
          <p>{r.preAuthorizedReversibleFallback}</p>
          {r.fallbackOwner && (
            <div>Owner · {replaceBindingIds(r.fallbackOwner, agentNames)}</div>
          )}
          {r.revisitAt && (
            <div>
              Revisit <Timestamp value={r.revisitAt} />
            </div>
          )}
        </div>
      )}

      <section className="inbox-section">
        <h3>What is blocked</h3>
        <p>{fmt(r.whatIsBlocked)}</p>
      </section>

      <section className="inbox-section inbox-section-highlight">
        <h3>Exact decision needed</h3>
        <p>{fmt(r.exactDecision)}</p>
        {r.secureProviderUrl && (
          <a
            className="inbox-provider-link"
            href={r.secureProviderUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open {new URL(r.secureProviderUrl).hostname}{' '}
            <ExternalLink aria-label="opens in new tab" />
          </a>
        )}
      </section>

      <section className="inbox-section">
        <h3>Context &amp; evidence</h3>
        <dl className="inbox-context-dl">
          <dt>Already tried</dt>
          <dd>
            {r.whatWasTried.length > 0 ? (
              <ul className="inbox-evidence-list">
                {r.whatWasTried.map((item, idx) => (
                  <li key={idx}>{fmt(item)}</li>
                ))}
              </ul>
            ) : (
              'No attempts recorded'
            )}
          </dd>
          <dt>In parallel</dt>
          <dd>
            {r.parallelWorkContinuing.length > 0
              ? r.parallelWorkContinuing.map(fmt).join(' · ')
              : 'No parallel work'}
          </dd>
          {!r.preAuthorizedReversibleFallback && !closed && (
            <>
              <dt>If no reply</dt>
              <dd>Keep dependent work parked and escalated.</dd>
            </>
          )}
        </dl>
      </section>

      <section className="inbox-section">
        <div className="inbox-section-head">
          <h3>Available actions</h3>
          <HelpTip
            label="About decision consequences"
            align="left"
            content="Choosing an option opens a confirmation dialog before anything is sent. Decisions requiring owner authorization are recorded with an idempotent receipt and only resume work after verification passes."
          />
        </div>
        <div className="inbox-options">
          {r.options.map((option) => {
            const content = (
              <span>
                <strong>
                  {option.label}
                  {option.requiresOwnerAuth && (
                    <span className="inbox-auth-tag">Owner auth</span>
                  )}
                </strong>
                <small>{option.consequence}</small>
              </span>
            )
            return canReply(r) ? (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                aria-label={option.label}
                onClick={() => choose({ request: r, option })}
              >
                {content}
                <ChevronRight aria-hidden="true" />
              </button>
            ) : (
              <div key={option.id}>{content}</div>
            )
          })}
        </div>

        {canReply(r) && (
          <label className="inbox-note-field">
            <span>Optional note</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => onNoteChange(e.target.value)}
              placeholder="Add rationale, constraints, or follow-up instructions…"
              disabled={busy}
            />
            <small className="field-hint">
              Carried into the confirmation dialog when you choose an action. Do
              not paste tokens, passwords, or secrets here.
            </small>
          </label>
        )}
      </section>

      <section className="inbox-section">
        <h3>Verification &amp; receipts</h3>
        <div className="inbox-check">
          <div>
            <strong>
              <ShieldCheck aria-hidden="true" /> Verification ·{' '}
              {check.passed === true
                ? 'Passed'
                : check.passed === false
                  ? 'Failed'
                  : r.status === 'verification_pending'
                    ? 'Pending'
                    : 'Unchecked'}{' '}
              <HelpTip
                label="About verification before resume"
                content="Replying records your decision, but blocked work resumes only after an independent check confirms the dependency is satisfied."
              />
            </strong>
            <p>{fmt(check.description)}</p>
            {check.failureReason && (
              <p className="inbox-danger">{fmt(check.failureReason)}</p>
            )}
            {check.lastCheckedAt && (
              <small>
                Last checked <Timestamp value={check.lastCheckedAt} />
              </small>
            )}
          </div>
          {canVerify(r) && (
            <button
              type="button"
              className="btn btn-cta"
              disabled={busy}
              onClick={() => choose({ request: r })}
            >
              Verify
            </button>
          )}
        </div>

        {receipts.length > 0 && (
          <div className="inbox-receipts-grid">
            {receipts.map((rec) => (
              <div className="inbox-receipt" key={rec.receiptId}>
                <strong>
                  <ReceiptText aria-hidden="true" /> Decision receipt ·{' '}
                  <Timestamp value={rec.recordedAt} />
                </strong>
                <p>
                  {replaceBindingIds(rec.actor, agentNames)} ·{' '}
                  {r.options.find((o) => o.id === rec.optionId)?.label}
                </p>
                <p>{fmt(rec.summary)}</p>
                {rec.resumeCommandId ? (
                  <strong className="inbox-good">
                    <CheckCircle2 aria-hidden="true" /> Work resumed once
                  </strong>
                ) : (
                  <small>No resume dispatched</small>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <TechDetails label="Technical details">
        <div>
          Request ID: <code>{r.id}</code>
        </div>
        {r.linkedRunIds.length > 0 && (
          <div>
            Linked runs: <code>{r.linkedRunIds.join(', ')}</code>
          </div>
        )}
        {receipts.map((rec) => (
          <div key={rec.receiptId}>
            Receipt: <code>{rec.receiptId}</code>
            {rec.resumeCommandId && (
              <>
                {' '}
                · Resume command: <code>{rec.resumeCommandId}</code>
              </>
            )}
          </div>
        ))}
      </TechDetails>
    </article>
  )
}
