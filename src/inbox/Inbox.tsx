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
  const current = useRef<AbortController | null>(null)
  const retryKeys = useRef(new Map<string, string>())
  const [focus, setFocus] = useState('')
  useEffect(() => {
    if (focus) {
      document.getElementById('inbox-' + focus)?.focus()
      setFocus('')
    }
  }, [focus])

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

  return (
    <div className="inbox-queue">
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
          {data.requests.length === 0 && (
            <p className="empty">No owner requests.</p>
          )}
          <div className="inbox-projects">
            {projectGroups(data.requests).map((group) => (
              <section className="inbox-project" key={group[0].projectId}>
                <h2>
                  {group[0].projectName}
                  <small>
                    {group.length} {group.length === 1 ? 'request' : 'requests'}
                  </small>
                </h2>
                {group.map((request) => (
                  <RequestCard
                    key={request.id}
                    request={request}
                    choose={openDecision}
                    busy={busy}
                    receipts={data.receipts.filter(
                      (rec) => rec.requestId === request.id,
                    )}
                  />
                ))}
              </section>
            ))}
          </div>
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
              {decision.request.title}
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
  receipts,
}: {
  request: OwnerInboxRequest
  choose: (d: Decision) => void
  busy: boolean
  receipts: InboxDecisionReceipt[]
}) {
  const check = r.verification
  const closed = r.status === 'resolved' || r.status === 'proceeded_reversible'
  const failure = r.status === 'verification_failed'
  const parked = r.status === 'expired_parked'
  const spendEstimates = extractSpendEstimates(r)
  return (
    <article className="inbox-card" aria-labelledby={'inbox-' + r.id}>
      <div className="inbox-meta">
        <strong className={'inbox-priority ' + r.priority}>{r.priority}</strong>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {r.riskCategory.replaceAll('_', ' ')}
          <HelpTip
            label={`About ${r.riskCategory.replaceAll('_', ' ')} risk`}
            align="left"
            content={riskCategoryHelp[r.riskCategory]}
          />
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
        >
          {statusLabels[r.status]}
        </b>
      </div>
      <h3
        tabIndex={-1}
        id={'inbox-' + r.id}
        title={r.title}
        style={{
          overflowWrap: 'break-word',
          wordBreak: 'normal',
          whiteSpace: 'normal',
        }}
      >
        {r.title}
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
        <dd>{r.whatIsBlocked}</dd>
        <dt>Already tried</dt>
        <dd>{r.whatWasTried.join(' · ') || 'No attempts recorded'}</dd>
        <dt>In parallel</dt>
        <dd>{r.parallelWorkContinuing.join(' · ') || 'No parallel work'}</dd>
        {!r.preAuthorizedReversibleFallback && !closed && (
          <>
            <dt>Fallback</dt>
            <dd>Keep dependent work parked.</dd>
          </>
        )}
      </dl>
      <div className="inbox-options">
        <strong>{r.exactDecision}</strong>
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
          <p>{check.description}</p>
          {check.failureReason && (
            <p className="inbox-danger">{check.failureReason}</p>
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
            {rec.actor} · {r.options.find((o) => o.id === rec.optionId)?.label}
          </p>
          <p>{rec.summary}</p>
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
