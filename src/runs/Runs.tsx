import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, FlaskConical, Radio, RotateCcw } from 'lucide-react'
import type {
  CommandReceipt,
  RunControlSnapshot,
} from '../../contracts/run-control-v2.ts'
import { Pixel } from '../office/presentation.tsx'
import { runsClient, RunsError, type Submission } from './client.ts'
import { scenarios, simulate } from './fixtures.ts'
import { isRunControlSnapshot } from './validation.ts'
import { Dashboard } from './Dashboard.tsx'
import type { BindingOption } from './Controls.tsx'

type Scenario = keyof typeof scenarios
export function Runs({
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
  const mode = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, choose] = useState<Scenario>('Run control')
  return (
    <div className="rc">
      <div className="rc-header">
        <div className="brand">
          <Pixel />
          Watchhouse
        </div>
        <button className="btn" onClick={back}>
          <ArrowLeft />
          Office
        </button>
        <div className={'rc-mode ' + (live ? 'live' : '')}>
          {live ? <Radio /> : <FlaskConical />}
          <select
            aria-label="Runs source"
            autoFocus
            value={live ? 'live' : 'fixture'}
            onChange={(e) => mode(e.target.value === 'live')}
          >
            <option value="fixture">Fixture preview</option>
            <option value="live">Live control</option>
          </select>
        </div>
        {!live && (
          <label>
            Scenario
            <select
              aria-label="Runs scenario"
              value={scenario}
              onChange={(e) => choose(e.target.value as Scenario)}
            >
              {Object.keys(scenarios).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <main>
        <Workspace
          key={live ? 'live' : scenario}
          scenario={scenario}
          live={live}
        />
      </main>
    </div>
  )
}

function fixture(name: Scenario) {
  const initial = scenarios[name]()
  if (!isRunControlSnapshot(initial, 'fixture'))
    throw new Error('Invalid run control fixture')
  return initial
}
function Workspace({ live, scenario }: { live: boolean; scenario: Scenario }) {
  const [data, set] = useState<RunControlSnapshot | null>(() =>
    live ? null : fixture(scenario),
  )
  const [receipt, ack] = useState<CommandReceipt | null>(null)
  const [error, fail] = useState<RunsError | null>(null)
  const [busy, working] = useState(false)
  const [bindingOptions, setBindingOptions] = useState<BindingOption[]>([])
  const [api] = useState(() => runsClient())
  const current = useRef<AbortController | null>(null)
  const denied = useRef(false)

  // A command supersedes an older GET. Only the current request can publish a
  // snapshot, and no write is automatically retried after a lost response.
  async function refresh(
    operation?: (signal: AbortSignal) => Promise<CommandReceipt | void>,
  ) {
    if (!operation && current.current) return
    current.current?.abort()
    const active = new AbortController()
    current.current = active
    const signal = active.signal
    if (operation) {
      working(true)
      ack(null)
    }
    try {
      const result = await operation?.(signal)
      if (signal.aborted) return
      const next = await api.load(signal)
      if (signal.aborted) return
      set(next)
      denied.current = false
      fail(null)
      if (live) {
        try {
          const regRes = await fetch('/api/v1/registry', { cache: 'no-store', signal })
          if (regRes.status === 200 && !signal.aborted) {
            const reg = (await regRes.json()) as {
              profiles?: Array<{ id?: unknown; name?: unknown }>
              bindings?: Array<{
                bindingId?: unknown
                projectId?: unknown
                profileId?: unknown
                role?: unknown
                status?: unknown
              }>
            }
            const profileNameById = new Map<string, string>()
            for (const p of Array.isArray(reg.profiles) ? reg.profiles : []) {
              if (typeof p.id === 'string' && typeof p.name === 'string') {
                profileNameById.set(p.id, p.name)
              }
            }
            const opts: BindingOption[] = []
            for (const b of Array.isArray(reg.bindings) ? reg.bindings : []) {
              if (
                b.status === 'active' &&
                typeof b.bindingId === 'string' &&
                typeof b.projectId === 'string'
              ) {
                const profileName =
                  (typeof b.profileId === 'string' &&
                    profileNameById.get(b.profileId)) ||
                  String(b.profileId ?? b.bindingId)
                const roleLabel = typeof b.role === 'string' ? b.role : 'agent'
                opts.push({
                  bindingId: b.bindingId,
                  projectId: b.projectId,
                  label: `${profileName} (${roleLabel}) — ${b.bindingId}`,
                })
              }
            }
            if (!signal.aborted) setBindingOptions(opts)
          }
        } catch {
          // Best-effort enrichment only; never fail Runs if registry is unavailable.
        }
      }
      // A later poll may confirm a previously pending command or revoke access.
      ack(
        result && next.projects.some((p) => p.projectId === result.projectId)
          ? result
          : null,
      )
    } catch (e) {
      if (signal.aborted) return
      const problem = e instanceof RunsError ? e : new RunsError(503)
      denied.current = problem.status === 401 || problem.status === 403
      if (denied.current || (!operation && !data)) {
        set(null)
      }
      ack(null)
      fail(problem)
    } finally {
      if (!signal.aborted) {
        current.current = null
        working(false)
      }
    }
  }
  useEffect(() => {
    if (!live) return
    const poll = () => {
      if (!document.hidden && !denied.current) void refresh()
    }
    poll()
    const timer = setInterval(poll, 10_000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      current.current?.abort()
      current.current = null
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [live])
  function send(req: Submission): boolean {
    if (!data || busy) return false
    if (live) {
      void refresh((signal) => api.submit(data, req, signal))
      return true
    }
    const result = simulate(
      data,
      req,
      new Date(Date.parse(data.snapshotAt) + 1000).toISOString(),
    )
    if (!result) {
      ack(null)
      fail(new RunsError(422))
      return true
    }
    set(result.snapshot)
    ack(result.receipt)
    fail(null)
    return true
  }
  return (
    <>
      <div className="rc-title rc-line">
        <div>
          <h1>Run control</h1>
          <p>
            {live
              ? 'Live control · Refreshes every 10 seconds'
              : 'Offline preview · No provider requests'}
          </p>
        </div>
        <div className="row">
          {data && (
            <time dateTime={data.snapshotAt}>
              {data.snapshotAt.slice(11, 19)} UTC
            </time>
          )}
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              if (live) void refresh()
              else {
                set(fixture(scenario))
                fail(null)
                ack(null)
              }
            }}
          >
            <RotateCcw />
            {live ? 'Refresh' : 'Reset'}
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="notice">
          {error.message}
          {live &&
            !denied.current &&
            ' Refresh to verify the current state before sending another command.'}
        </p>
      )}
      {live && error?.status === 401 && (
        <form
          className="rc-login rc-panel"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            if (busy) return
            const input = e.currentTarget.querySelector('input')!
            const secret = input.value
            input.value = ''
            if (secret) void refresh((signal) => api.session(secret, signal))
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
      {busy && <p role="status">Waiting for server confirmation…</p>}
      {!data && !error && !busy && <p role="status">Loading run control…</p>}
      {receipt && (
        <p className="notice" role="status">
          <b>
            {receipt.noOp
              ? 'No change'
              : receipt.accepted
                ? 'Accepted'
                : 'Refused'}{' '}
            · {receipt.receiptId}
          </b>{' '}
          · {receipt.summary}
          {receipt.requiresReconciliation && ' Reconciliation required.'}
        </p>
      )}
      {data && (
        <div inert={busy}>
          <Dashboard
            data={data}
            send={send}
            busy={busy}
            bindingOptions={bindingOptions}
          />
        </div>
      )}
    </>
  )
}
