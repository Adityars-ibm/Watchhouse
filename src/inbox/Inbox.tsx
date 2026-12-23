import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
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
} from '../ui/format.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  canReply,
  canVerify,
  projectGroups,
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
const statusLabels = {
  waiting_owner: 'Waiting for owner',
  verification_pending: 'Verification pending',
  verification_failed: 'Verification failed',
  expired_parked: 'Expired · parked',
  resolved: 'Resolved',
  proceeded_reversible: 'Reversible fallback applied',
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

function statusSortRank(status: OwnerInboxRequest['status']): number {
  switch (status) {
    case 'verification_failed':
    case 'waiting_owner':
    case 'verification_pending':
    case 'expired_parked':
      return 0
    case 'resolved':
    case 'proceeded_reversible':
      return 1
  }
}

type Decision = { request: OwnerInboxRequest; option?: DecisionOption }

export function Inbox({
  back,
  live: controlledLive,
  onLiveChange,
}: {
  back: () => void
  live?: boolean
  onLiveChange?: (live: boolean) => void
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
        fixture={fixtures[scenario]}
      />
    </Panel>
  )
}

function Queue({
  live,
  fixture,
}: {
  live: boolean
  fixture: () => OwnerInboxSnapshot
}) {
  const [data, setData] = useState<OwnerInboxSnapshot | null>(() =>
    live ? null : fixture(),
  )
  const [busy, setBusy] = useState(false)
  const [authRequired, setAuthRequired] = useState(false)
  const [error, setError] = useState('')
  const [decision, setDecision] = useState<Decision | null>(null)
  const [note, setNote] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [projectFilter, setProjectFilter] = useState('')
  const [priorityFilter, setPriorityFilter] = useState<
    OwnerInboxRequest['priority'] | 'all'
  >('all')
  const current = useRef<AbortController | null>(null)
  const retryKeys = useRef(new Map<string, string>())
  const [focus, setFocus] = useState('')
  const [agentNames, setAgentNames] = useState<Map<string, string>>(
    () => new Map(),
  )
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

  function openDecision(next: Decision) {
    setNote('')
    setDecision(next)
  }

  function closeDecision() {
    setDecision(null)
    setNote('')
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
    setNote('')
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
          setFocus(request.id)
          return
        }
        await apiJson(
          endpoint + '/' + encodeURIComponent(request.id) + '/' + action,
          signal,
          body ?? {},
        )
        if (signal.aborted) return
      }
      if (!live) {
        retryKeys.current.clear()
        setData(fixture())
        return
      }
      // Only a fresh server projection can say whether a reply passed verification.
      const next = await apiJson(endpoint, signal)
      if (signal.aborted) return
      if (!validateInboxSnapshot(next, 'live')) throw new Error()
      setData(next)
      if (intent) setFocus(intent.request.id)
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

  const projectOptions = data
    ? [
        ...new Map(
          data.requests.map((r) => [r.projectId, r.projectName]),
        ).entries(),
      ].sort((a, b) => a[1].localeCompare(b[1]))
    : []
  const filteredRequests = data
    ? data.requests.filter(
        (r) =>
          matchesStatusFilter(r.status, statusFilter) &&
          (!projectFilter || r.projectId === projectFilter) &&
          (priorityFilter === 'all' || r.priority === priorityFilter),
      )
    : []
  const hasFilters = Boolean(
    statusFilter !== 'all' || projectFilter || priorityFilter !== 'all',
  )
  const requestById = data
    ? new Map(data.requests.map((r) => [r.id, r]))
    : new Map<string, OwnerInboxRequest>()

  return (
    <div className="inbox-queue">
      <style>{`
        .inbox-queue,
        .inbox-card,
        .inbox-options,
        .inbox-project,
        .inbox-projects,
        .inbox-digest {
          overflow-wrap: break-word;
          word-break: normal;
        }
        .inbox-project h2,
        .inbox-card h3 {
          overflow-wrap: break-word;
          word-break: normal;
          hyphens: none;
        }
      `}</style>
      <div className="inbox-toolbar">
        <span role="status">
          {busy ? (
            'Updating inbox…'
          ) : data ? (
            <>
              <InboxIcon /> Snapshot <Timestamp value={data.snapshotAt} />
            </>
          ) : null}
        </span>
        <button className="btn" disabled={busy} onClick={() => void update()}>
          <RefreshCw />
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
      {data && (
        <>
          <Digest digest={data.digest} />
          {data.requests.length > 0 && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div
                className="rooms-kind-filters"
                role="group"
                aria-label="Filter requests by status"
              >
                {STATUS_FILTERS.map((f) => {
                  const count = data.requests.filter(
                    (r) =>
                      matchesStatusFilter(r.status, f.id) &&
                      (!projectFilter || r.projectId === projectFilter) &&
                      (priorityFilter === 'all' ||
                        r.priority === priorityFilter),
                  ).length
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className="rooms-pill"
                      aria-pressed={statusFilter === f.id}
                      onClick={() => setStatusFilter(f.id)}
                    >
                      {f.label} ({count})
                    </button>
                  )
                })}
              </div>
              {projectOptions.length > 0 && (
                <select
                  aria-label="Filter requests by project"
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  style={{
                    width: 'auto',
                    minWidth: 150,
                    height: 34,
                    padding: '0 10px',
                    borderRadius: 8,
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
                onChange={(e) =>
                  setPriorityFilter(
                    e.target.value as OwnerInboxRequest['priority'] | 'all',
                  )
                }
                style={{
                  width: 'auto',
                  minWidth: 135,
                  height: 34,
                  padding: '0 10px',
                  borderRadius: 8,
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
                  style={{ minHeight: 30, padding: '4px 10px', fontSize: 12 }}
                  onClick={() => {
                    setStatusFilter('all')
                    setProjectFilter('')
                    setPriorityFilter('all')
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          )}
          {data.requests.length === 0 && (
            <p className="empty">No owner requests.</p>
          )}
          {data.requests.length > 0 && filteredRequests.length === 0 && (
            <p className="empty">No owner requests match the current filters.</p>
          )}
          <div className="inbox-projects">
            {projectGroups(filteredRequests).map((group) => (
              <section className="inbox-project" key={group[0].projectId}>
                <h2>
                  {group[0].projectName}
                  <small>
                    {group.length} {group.length === 1 ? 'request' : 'requests'}
                  </small>
                </h2>
                {[...group]
                  .sort(
                    (a, b) =>
                      statusSortRank(a.status) - statusSortRank(b.status),
                  )
                  .map((request) => (
                    <RequestCard
                      key={request.id}
                      request={request}
                      choose={openDecision}
                      busy={busy}
                      agentNames={agentNames}
                      receipts={data.receipts.filter(
                        (rec) => rec.requestId === request.id,
                      )}
                    />
                  ))}
              </section>
            ))}
          </div>
          {data.receipts.length > 0 && (
            <details className="inbox-card" open>
              <summary
                style={{
                  cursor: 'pointer',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  listStyle: 'revert',
                }}
              >
                <ReceiptText aria-hidden="true" style={{ width: 15, height: 15 }} />
                Resolved receipts ({data.receipts.length})
              </summary>
              <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
                {data.receipts.map((rec) => {
                  const req = requestById.get(rec.requestId)
                  const optionLabel = req?.options.find(
                    (o) => o.id === rec.optionId,
                  )?.label
                  return (
                    <div className="inbox-receipt" key={rec.receiptId}>
                      <strong>
                        <ReceiptText aria-hidden="true" />{' '}
                        {cleanDoublePunctuation(
                          replaceBindingIds(
                            req?.title ?? rec.requestId,
                            agentNames,
                          ),
                        )}{' '}
                        · <Timestamp value={rec.recordedAt} />
                      </strong>
                      <p>
                        {replaceBindingIds(rec.actor, agentNames)}
                        {optionLabel ? ` · ${optionLabel}` : ''} ·{' '}
                        <code>{rec.receiptId}</code>
                      </p>
                      <p>
                        {cleanDoublePunctuation(
                          replaceBindingIds(rec.summary, agentNames),
                        )}
                      </p>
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
            <h3
              title={decision.request.title}
              style={{
                overflowWrap: 'break-word',
                wordBreak: 'normal',
                whiteSpace: 'normal',
              }}
            >
              {cleanDoublePunctuation(
                replaceBindingIds(decision.request.title, agentNames),
              )}
            </h3>
          </div>
          {decision.option ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div>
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
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add context or conditions for this decision…"
                  disabled={busy}
                />
              </label>
            </div>
          ) : (
            <p>{decision.request.verification.description}</p>
          )}
          <div className="notice">
            {live
              ? 'Dependent work can resume only after successful verification.'
              : 'Fixture preview only. No live changes or external checks.'}
          </div>
          <div className="row spread">
            <button className="btn" onClick={closeDecision}>
              Cancel
            </button>
            <button
              className="btn primary"
              onClick={() => void update(decision, note)}
            >
              {decisionButtonLabel(decision, live, note)}
              <ArrowUpRight />
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function Digest({ digest: d }: { digest: OwnerInboxSnapshot['digest'] }) {
  return (
    <div className="inbox-digest" aria-live="polite">
      <div>
        <h2>
          Needs You{' '}
          <HelpTip
            label="About Needs You"
            align="left"
            content="Decisions that cannot proceed without explicit owner input. Ordinary blocked items are resolved by agents without bothering you."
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
            <b>{d.expiredParkedCount}</b>Expired & parked
          </span>
        </div>
      </div>
      <div>
        <h2>Ordinary blocked</h2>
        <span>
          <b>{d.ordinaryBlockedCount}</b>No owner action
        </span>
      </div>
    </div>
  )
}

function RequestCard({
  request: r,
  choose,
  busy,
  agentNames,
  receipts,
}: {
  request: OwnerInboxRequest
  choose: (d: Decision) => void
  busy: boolean
  agentNames: Map<string, string>
  receipts: InboxDecisionReceipt[]
}) {
  const fmt = (value: string) =>
    cleanDoublePunctuation(replaceBindingIds(value, agentNames))
  const check = r.verification
  const closed = r.status === 'resolved' || r.status === 'proceeded_reversible'
  const failure = r.status === 'verification_failed'
  const parked = r.status === 'expired_parked'
  const spendEstimates = extractSpendEstimates(r)
  return (
    <article className="inbox-card" aria-labelledby={'inbox-' + r.id}>
      <div
        className="inbox-meta"
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' }}
      >
        <strong className={'inbox-priority ' + r.priority}>{r.priority}</strong>
        <span aria-hidden="true" style={{ opacity: 0.45 }}>
          ·
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {r.riskCategory.replaceAll('_', ' ')}
          <HelpTip
            label={`About ${r.riskCategory.replaceAll('_', ' ')} risk`}
            align="left"
            content={riskCategoryHelp[r.riskCategory]}
          />
        </span>
        <span aria-hidden="true" style={{ opacity: 0.45 }}>
          ·
        </span>
        <span>
          <Timer />
          {r.effortEstimate}
        </span>
        <b
          className={
            closed
              ? 'inbox-good'
              : failure || parked
                ? 'inbox-danger'
                : 'inbox-gold'
          }
          style={{ marginLeft: 'auto' }}
        >
          {statusLabels[r.status]}
        </b>
      </div>
      <h3
        tabIndex={-1}
        id={'inbox-' + r.id}
        title={fmt(r.title)}
        style={{
          overflowWrap: 'break-word',
          wordBreak: 'normal',
          whiteSpace: 'normal',
        }}
      >
        {fmt(r.title)}
      </h3>
      {spendEstimates.length > 0 && (
        <div
          className="inbox-meta"
          aria-label="Estimated spend or token impact"
          style={{
            background: '#ffbf5c14',
            border: '1px solid #ffbf5c44',
            borderRadius: 8,
            padding: '7px 10px',
            color: '#ffd996',
          }}
        >
          <strong>Estimate:</strong>
          <span>{spendEstimates.join(' · ')}</span>
        </div>
      )}
      <div className="inbox-meta">
        <Clock3 />
        Deadline <Timestamp value={r.deadlineAt} />
        <HelpTip
          label="About expiry and reversible fallback"
          content="Missing a deadline never grants consent on high-risk actions—requests remain parked and escalated. Only low-risk reversible assumptions may use a pre-authorized fallback with an owner and revisit date."
        />
      </div>
      {(failure || parked) && (
        <div className="inbox-warning">
          <AlertTriangle />
          {failure
            ? 'Still open. Blocked work cannot resume.'
            : 'Escalated. Timeout never grants consent.'}
        </div>
      )}
      {r.preAuthorizedReversibleFallback && (
        <div className="inbox-fallback">
          <strong>Pre-authorized reversible fallback</strong>
          <p>{r.preAuthorizedReversibleFallback}</p>
          {r.fallbackOwner && <div>Owner · {r.fallbackOwner}</div>}
          {r.revisitAt && (
            <div>
              Revisit <Timestamp value={r.revisitAt} />
            </div>
          )}
        </div>
      )}
      <dl>
        <dt>Blocked</dt>
        <dd>{fmt(r.whatIsBlocked)}</dd>
        <dt>Already tried</dt>
        <dd>
          {r.whatWasTried.map(fmt).join(' · ') || 'No attempts recorded'}
        </dd>
        <dt>In parallel</dt>
        <dd>
          {r.parallelWorkContinuing.map(fmt).join(' · ') || 'No parallel work'}
        </dd>
        {!r.preAuthorizedReversibleFallback && !closed && (
          <>
            <dt>Fallback</dt>
            <dd>Keep dependent work parked.</dd>
          </>
        )}
      </dl>
      <div className="inbox-options">
        <strong>{fmt(r.exactDecision)}</strong>
        {r.secureProviderUrl && (
          <a
            href={r.secureProviderUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open {new URL(r.secureProviderUrl).hostname}{' '}
            <ExternalLink aria-label="opens in new tab" />
          </a>
        )}
        {r.options.map((option) => {
          const content = (
            <span>
              <strong>{option.label}</strong>
              <small>{option.consequence}</small>
            </span>
          )
          return canReply(r) ? (
            <button
              key={option.id}
              disabled={busy}
              aria-label={option.label}
              onClick={() => choose({ request: r, option })}
            >
              {content}
              <ChevronRight />
            </button>
          ) : (
            <div key={option.id}>{content}</div>
          )
        })}
      </div>
      <div className="inbox-check">
        <div>
          <strong>
            <ShieldCheck /> Verification ·{' '}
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
          {check.lastCheckedAt && <Timestamp value={check.lastCheckedAt} />}
        </div>
        {canVerify(r) && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => choose({ request: r })}
          >
            Verify
          </button>
        )}
      </div>
      {receipts.map((rec) => (
        <div className="inbox-receipt" key={rec.receiptId}>
          <strong>
            <ReceiptText /> Decision receipt ·{' '}
            <Timestamp value={rec.recordedAt} />
          </strong>
          <p>
            {replaceBindingIds(rec.actor, agentNames)} ·{' '}
            {r.options.find((o) => o.id === rec.optionId)?.label}
          </p>
          <p>{fmt(rec.summary)}</p>
          {rec.resumeCommandId ? (
            <strong className="inbox-good">
              <CheckCircle2 /> Work resumed once
            </strong>
          ) : (
            <small>No resume dispatched</small>
          )}
        </div>
      ))}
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
