import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, FlaskConical, Radio, RotateCcw } from 'lucide-react'
import type {
  CommandReceipt,
  RunControlSnapshot,
  RunDetail,
} from '../../contracts/run-control-v2.ts'
import { Pixel } from '../office/presentation.tsx'
import { useInsideShell } from '../ui/AppHeader.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import { parseNavState } from '../ui/navigation.ts'
import { runsClient, RunsError, allowed, type Intent, type Submission } from './client.ts'
import { scenarios, simulate } from './fixtures.ts'
import { canRunControl, isRunControlSnapshot, isTerminalRun } from './validation.ts'
import { Dashboard } from './Dashboard.tsx'
import { RunDetailDrawer } from './RunDetail.tsx'
import { Controls, type BindingOption } from './Controls.tsx'

const UUID_LIKE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function safeProjectLabel(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim() ?? ''
  if (!trimmed || UUID_LIKE_RE.test(trimmed)) return fallback
  return trimmed
}

type Scenario = keyof typeof scenarios
export function Runs({
  projectId: controlledProjectId,
  back,
  live: controlledLive,
  onLiveChange,
}: {
  projectId?: string
  back: () => void
  live?: boolean
  onLiveChange?: (live: boolean) => void
}) {
  const insideShell = useInsideShell()
  const [localLive, setLocalLive] = useState(false)
  const live = controlledLive ?? localLive
  const mode = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, choose] = useState<Scenario>('Run control')
  const activeProjectId = live
    ? controlledProjectId !== undefined
      ? controlledProjectId
      : insideShell
        ? parseNavState(window.location.search).projectId
        : ''
    : ''
  const showLegacyHeader = !insideShell || !live
  return (
    <div className="rc">
      {showLegacyHeader && (
        <div className="rc-header">
          {!insideShell && (
            <>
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
            </>
          )}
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
      )}
      <main>
        <Workspace
          key={live ? `live-${activeProjectId}` : scenario}
          scenario={scenario}
          live={live}
          projectId={activeProjectId}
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
function Workspace({
  live,
  scenario,
  projectId,
}: {
  live: boolean
  scenario: Scenario
  projectId: string
}) {
  const [data, set] = useState<RunControlSnapshot | null>(() =>
    live ? null : fixture(scenario),
  )
  const [receipt, ack] = useState<CommandReceipt | null>(null)
  const [error, fail] = useState<RunsError | null>(null)
  const [busy, working] = useState(false)
  const [bindingOptions, setBindingOptions] = useState<BindingOption[]>([])
  const [projectProfileIds, setProjectProfileIds] = useState<
    Record<string, string[]> | undefined
  >(undefined)
  const [api] = useState(() => runsClient())
  const current = useRef<AbortController | null>(null)
  const denied = useRef(false)
  const [intent, setIntent] = useState<Intent | null>(null)
  // Run detail drawer state
  const [detailRunId, setDetailRunId] = useState<string | null>(null)
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const detailAbort = useRef<AbortController | null>(null)
  const detailRef = useRef<RunDetail | null>(null)
  const detailRunIdRef = useRef<string | null>(null)
  detailRunIdRef.current = detailRunId

  const updateDetail = useCallback((next: RunDetail | null) => {
    detailRef.current = next
    setDetail(next)
  }, [])

  // Clear disallowed control intents if snapshot state changes underneath.
  const activeIntent = data && intent && allowed(data, intent) ? intent : null
  useEffect(() => {
    if (intent && (!data || !allowed(data, intent))) {
      setIntent(null)
    }
  }, [data, intent])

  // Abort any in-flight run detail fetch on unmount.
  useEffect(() => {
    return () => {
      detailAbort.current?.abort()
      detailAbort.current = null
    }
  }, [])

  // A command supersedes an older GET. Only the current request can publish a
  // snapshot, and no write is automatically retried after a lost response.
  async function refresh(
    operation?: (signal: AbortSignal) => Promise<CommandReceipt | void>,
  ): Promise<{ ok: boolean; snapshot?: RunControlSnapshot }> {
    if (!operation && current.current) return { ok: false }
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
      if (signal.aborted) return { ok: false }
      const next = await api.load(signal)
      if (signal.aborted) return { ok: false }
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
            const byProject: Record<string, Set<string>> = {}
            for (const b of Array.isArray(reg.bindings) ? reg.bindings : []) {
              if (
                b.status === 'active' &&
                typeof b.bindingId === 'string' &&
                typeof b.projectId === 'string'
              ) {
                if (typeof b.profileId === 'string') {
                  if (!byProject[b.projectId]) {
                    byProject[b.projectId] = new Set()
                  }
                  byProject[b.projectId].add(b.profileId)
                }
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
            const profileMap: Record<string, string[]> = {}
            for (const [pid, setIds] of Object.entries(byProject)) {
              profileMap[pid] = Array.from(setIds)
            }
            if (!signal.aborted) {
              setBindingOptions(opts)
              setProjectProfileIds(profileMap)
            }
          }
        } catch {
          // Best-effort enrichment only; never fail Runs if registry is unavailable.
        }
      }
      if (signal.aborted) return { ok: false }
      // A later poll may confirm a previously pending command or revoke access.
      ack(
        result && next.projects.some((p) => p.projectId === result.projectId)
          ? result
          : null,
      )
      return { ok: true, snapshot: next }
    } catch (e) {
      if (signal.aborted) return { ok: false }
      const problem = e instanceof RunsError ? e : new RunsError(503)
      denied.current = problem.status === 401 || problem.status === 403
      if (denied.current || (!operation && !data)) {
        set(null)
      }
      ack(null)
      fail(problem)
      return { ok: false }
    } finally {
      if (!signal.aborted) {
        current.current = null
        working(false)
      }
    }
  }

  const fetchRunDetail = useCallback(
    (runId: string, { silent }: { silent: boolean }) => {
      detailAbort.current?.abort()
      const ac = new AbortController()
      detailAbort.current = ac
      if (!silent) {
        updateDetail(null)
        setDetailError(null)
        setDetailLoading(true)
      }
      api.loadRunDetail(runId, ac.signal).then(
        (d) => {
          if (ac.signal.aborted) return
          updateDetail(d)
          setDetailError(null)
          setDetailLoading(false)
        },
        (err) => {
          if (ac.signal.aborted) return
          if (!silent || (err instanceof RunsError && err.status === 404)) {
            setDetailError(
              err instanceof RunsError ? err.message : 'Failed to load run detail.',
            )
          }
          setDetailLoading(false)
        },
      )
    },
    [api, updateDetail],
  )

  const fetchRunDetailRef = useRef(fetchRunDetail)
  fetchRunDetailRef.current = fetchRunDetail

  useEffect(() => {
    if (!live) return
    const poll = () => {
      if (document.hidden || denied.current) return
      void refresh().then((res) => {
        if (!res.ok || !res.snapshot) return
        const openId = detailRunIdRef.current
        if (!openId) return
        const prevDetail = detailRef.current
        // Once terminal state for this open run has been loaded, stop polling it.
        if (prevDetail?.run.runId === openId && isTerminalRun(prevDetail.run.state)) {
          return
        }
        // If still active or newly transitioned to terminal, perform one silent
        // background fetch so finalText and terminal events are loaded cleanly.
        if (res.snapshot.runs.some((r) => r.runId === openId)) {
          fetchRunDetailRef.current(openId, { silent: true })
        }
      })
    }
    poll()
    const timer = setInterval(poll, 10_000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      current.current?.abort()
      current.current = null
      detailAbort.current?.abort()
      detailAbort.current = null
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

  const openRunDetail = useCallback(
    (runId: string) => {
      setDetailRunId(runId)
      if (!live) {
        detailAbort.current?.abort()
        detailAbort.current = null
        setDetailError(null)
        setDetailLoading(false)
        const run = data?.runs.find((r) => r.runId === runId) ?? null
        updateDetail(
          run
            ? {
                run,
                finalText: null,
                outputTruncated: false,
                inputSummary: {},
                activityEvents: [],
                handoffs: [],
              }
            : null,
        )
        return
      }
      const sameOpen = detailRef.current?.run.runId === runId
      if (sameOpen && isTerminalRun(detailRef.current!.run.state)) {
        return
      }
      fetchRunDetail(runId, { silent: sameOpen })
    },
    [live, data, fetchRunDetail, updateDetail],
  )

  const closeDetail = useCallback(() => {
    detailAbort.current?.abort()
    detailAbort.current = null
    setDetailRunId(null)
    updateDetail(null)
    setDetailError(null)
    setDetailLoading(false)
  }, [updateDetail])

  // Derive run capabilities from the live snapshot (snapshot is authoritative).
  const detailRunInSnapshot = detailRunId
    ? data?.runs.find(
        (r) =>
          r.runId === detailRunId &&
          (!projectId || r.projectId === projectId),
      ) ?? null
    : null
  const detailProject = detailRunInSnapshot ? data?.projects.find((p) => p.projectId === detailRunInSnapshot.projectId) ?? null : null
  const canDetailCancel = !!(detailRunInSnapshot && detailProject && data && canRunControl(detailProject, data.capabilities, detailRunInSnapshot, 'cancel'))
  const canDetailReconcile = !!(detailRunInSnapshot && detailProject && data && canRunControl(detailProject, data.capabilities, detailRunInSnapshot, 'reconcile'))
  const scopedProjectName = projectId
    ? safeProjectLabel(
        data?.projects.find((p) => p.projectId === projectId)?.projectName,
        'Selected project',
      )
    : ''

  return (
    <>
      <div className="rc-title rc-line">
        <div>
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <h1>Run control</h1>
            {live && (
              <span
                className={projectId ? 'wh-scope-pill active' : 'wh-scope-pill'}
                aria-label={
                  projectId
                    ? `Scoped to project ${scopedProjectName}`
                    : 'Showing all projects'
                }
              >
                {projectId ? `Project: ${scopedProjectName}` : 'All projects'}
              </span>
            )}
          </div>
          <p>
            {live
              ? 'Live control · Refreshes every 10 seconds'
              : 'Offline preview · No provider requests'}
          </p>
        </div>
        <div className="row">
          {data && <Timestamp value={data.snapshotAt} />}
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
      {error && !(live && (error.status === 401 || error.status === 403)) && (
        <p role="alert" className="notice">
          {error.message}
          {live &&
            !denied.current &&
            ' Refresh to verify the current state before sending another command.'}
        </p>
      )}
      {live && (error?.status === 401 || error?.status === 403) && (
        <OwnerAuthPrompt
          title="Sign in to view run control"
          description="Enter your local owner secret to inspect live runs, budgets, and control commands."
          onSignedIn={() => {
            denied.current = false
            fail(null)
            void refresh()
          }}
        />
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
            projectId={projectId}
            projectProfileIds={projectProfileIds}
            activeProjectId={projectId}
            onOpenRunDetail={openRunDetail}
            onOpenControl={setIntent}
          />
        </div>
      )}
      {activeIntent && data && (
        <Controls
          data={data}
          intent={activeIntent}
          close={() => setIntent(null)}
          busy={busy}
          bindingOptions={bindingOptions}
          send={(req) => {
            if (send(req)) setIntent(null)
          }}
        />
      )}
      {detailRunId && (
        <RunDetailDrawer
          detail={detail}
          loading={detailLoading}
          error={detailError}
          onClose={closeDetail}
          canCancel={canDetailCancel}
          canReconcile={canDetailReconcile}
          onCancel={
            canDetailCancel && detailRunInSnapshot && detailProject
              ? () => {
                  closeDetail()
                  setIntent({
                    kind: 'run',
                    projectId: detailRunInSnapshot.projectId,
                    runId: detailRunInSnapshot.runId,
                    command: 'cancel',
                  })
                }
              : undefined
          }
          onReconcile={
            canDetailReconcile && detailRunInSnapshot && detailProject
              ? () => {
                  closeDetail()
                  setIntent({
                    kind: 'run',
                    projectId: detailRunInSnapshot.projectId,
                    runId: detailRunInSnapshot.runId,
                    command: 'reconcile',
                  })
                }
              : undefined
          }
        />
      )}
    </>
  )
}
