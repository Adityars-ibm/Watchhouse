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
const format = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})
function Timestamp({ at }: { at: string }) {
  return <time dateTime={at}>{format.format(Date.parse(at))} UTC</time>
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
  const current = useRef<AbortController | null>(null)
  const retryKeys = useRef(new Map<string, string>())
  const [focus, setFocus] = useState('')
  useEffect(() => {
    if (focus) {
      document.getElementById('inbox-' + focus)?.focus()
      setFocus('')
    }
  }, [focus])

  async function update(intent?: Decision) {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setBusy(true)
    setError('')
    setAuthRequired(false)
    setDecision(null)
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
          body = { optionId: option.id, note: '', idempotencyKey }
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
              <InboxIcon /> Snapshot <Timestamp at={data.snapshotAt} />
            </>
          ) : null}
        </span>
        <button className="btn" disabled={busy} onClick={() => void update()}>
          <RefreshCw />
          {live ? 'Refresh' : 'Reset preview'}
        </button>
      </div>
      {error && (
        <div role="alert" className="notice">
          {error}
        </div>
      )}
      {live && authRequired && (
        <form
          className="rc-login rc-panel"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy) return
            const input = e.currentTarget.querySelector('input')
            if (!input) return
            const secret = input.value
            input.value = ''
            if (!secret) return
            setBusy(true)
            setError('')
            try {
              const res = await fetch('/api/v1/auth/session', {
                method: 'POST',
                cache: 'no-store',
                credentials: 'same-origin',
                redirect: 'error',
                headers: { Authorization: 'Bearer ' + secret },
              })
              if (res.status === 200 || res.status === 204) {
                setAuthRequired(false)
                setBusy(false)
                void update()
                return
              }
              setError(
                res.status === 401 || res.status === 403
                  ? 'Invalid owner secret or request rejected. Try again.'
                  : 'Unable to start owner session.',
              )
            } catch {
              setError('Unable to reach Watchhouse backend.')
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            Owner secret
            <input
              type="password"
              autoComplete="off"
              required
              disabled={busy}
            />
          </label>
          <button className="btn primary" disabled={busy}>
            Start owner session
          </button>
        </form>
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
                    choose={setDecision}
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
          close={() => setDecision(null)}
        >
          <div>
            <small>
              {decision.request.projectName} · {decision.request.id}
            </small>
            <h3>{decision.request.title}</h3>
          </div>
          {decision.option ? (
            <div>
              <strong>{decision.option.label}</strong>
              <p>{decision.option.consequence}</p>
              {decision.option.requiresOwnerAuth && (
                <strong className="inbox-gold">
                  Requires explicit owner authorization
                </strong>
              )}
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
            <button className="btn" onClick={() => setDecision(null)}>
              Cancel
            </button>
            <button
              className="btn primary"
              onClick={() => void update(decision)}
            >
              {decision.option
                ? live
                  ? 'Send reply'
                  : 'Preview reply'
                : live
                  ? 'Run verification'
                  : 'Preview verification'}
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
        <h2>Needs You</h2>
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
  return (
    <article className="inbox-card" aria-labelledby={'inbox-' + r.id}>
      <div className="inbox-meta">
        <strong className={'inbox-priority ' + r.priority}>{r.priority}</strong>
        <span>{r.riskCategory.replaceAll('_', ' ')}</span>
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
      <h3 tabIndex={-1} id={'inbox-' + r.id}>
        {r.title}
      </h3>
      <div className="inbox-meta">
        <Clock3 />
        Deadline <Timestamp at={r.deadlineAt} />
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
              Revisit <Timestamp at={r.revisitAt} />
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
                  : 'Unchecked'}
          </strong>
          <p>{check.description}</p>
          {check.failureReason && (
            <p className="inbox-danger">{check.failureReason}</p>
          )}
          {check.lastCheckedAt && <Timestamp at={check.lastCheckedAt} />}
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
            <ReceiptText /> Receipt · {rec.receiptId}
          </strong>
          <p>
            {rec.actor} · {r.options.find((o) => o.id === rec.optionId)?.label}
          </p>
          <p>{rec.summary}</p>
          {rec.resumeCommandId ? (
            <strong className="inbox-good">
              <CheckCircle2 /> Resume · {rec.resumeCommandId}
            </strong>
          ) : (
            <small>No resume dispatched</small>
          )}
        </div>
      ))}
      <small>
        {r.id}
        {r.linkedRunIds.length ? ' · ' + r.linkedRunIds.join(', ') : ''}
      </small>
    </article>
  )
}
