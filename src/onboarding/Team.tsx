import { StarterTeam } from './StarterTeam.tsx'
import { useEffect, useState } from 'react'
import type { Home, RuntimeState } from '../../contracts/onboarding-v1.ts'
import type {
  RegistryPlanRequest,
  RegistrySnapshot,
  RegistryPlanDiff,
} from '../../contracts/registry-v1.ts'
import { registryClient, RegistryError } from '../registry/client.ts'
import { applyEnabled } from '../registry/validation.ts'
import { Pixel } from '../office/presentation.tsx'

function roleLabel(value: string): string {
  return value === 'qa' || value === 'ui'
    ? value.toUpperCase()
    : value.replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase())
}

export function Team({
  home,
  runtime,
  close,
  registry,
  denied,
}: {
  home: Home
  runtime?: RuntimeState
  close: () => void
  registry: () => void
  denied: () => void
}) {
  const [controller] = useState(() => new AbortController())
  const [api] = useState(() => registryClient(controller.signal))
  const [snapshot, load] = useState<RegistrySnapshot>()
  const [draft, stage] = useState<RegistryPlanRequest>()
  const [plan, preview] = useState<RegistryPlanDiff | null>(null)
  const [key, setKey] = useState('')
  const [error, fail] = useState('')
  const [busy, work] = useState(false)

  async function run(fn: () => Promise<void>) {
    fail('')
    work(true)
    try {
      await fn()
    } catch (err) {
      if (controller.signal.aborted) return
      if (
        err instanceof RegistryError &&
        (err.status === 401 || err.status === 403)
      ) {
        denied()
        return
      }
      if (err instanceof RegistryError && err.diff) preview(err.diff)
      fail(
        err instanceof RegistryError
          ? err.message
          : 'Unable to load team settings.',
      )
    } finally {
      work(false)
    }
  }

  useEffect(() => {
    void run(async () => {
      const snap = await api.load()
      const { revision, projects, profiles, bindings } = snap
      load(snap)
      stage({
        expectedRevision: revision,
        projects: [...projects].sort(
          (a, b) => Number(b.id === home.id) - Number(a.id === home.id),
        ),
        profiles,
        bindings,
      })
    })
    return () => controller.abort()
  }, [])

  const project = draft?.projects.find((p) => p.id === home.id)
  const desk =
    draft?.bindings.filter(
      (b) => b.projectId === home.id && b.status === 'active',
    ) ?? []
  const ui = /front.?end|interface|react|design|mobile/i.test(
    home.goal +
      ' ' +
      home.review?.report.findings.find((f) => f.category === 'Dependencies')
        ?.text,
  )
  const roles = [
    'Manager',
    'Research',
    'Architect',
    ui ? 'UI' : 'Backend',
    'QA',
  ]
  const canApply = applyEnabled(plan)

  return (
    <div className="registry intake-team">
      <p>Suggested roles for {home.name}</p>
      <b>{roles.join(' · ')}</b>
      <p>
        Start planning with a manager and researcher. Each needs an isolated
        agent. New reviewers start in shadow mode.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking Registry…</p>}
      {snapshot && draft && project && (
        <>
          {!desk.length && !key && (
            <StarterTeam
              project={project}
              agents={snapshot.discoveredAgents}
              draft={draft}
              runtime={runtime}
              stage={(next) => {
                stage(next)
                preview(null)
                setKey(crypto.randomUUID())
              }}
            />
          )}
          <h3>Desk preview · {desk.length} assigned</h3>
          {desk.map((b, i) => (
            <div className="intake-desk" key={b.bindingId}>
              <Pixel look={i % 10} />
              <span>
                {draft.profiles.find((p) => p.id === b.profileId)?.name} ·{' '}
                {roleLabel(b.role)}
                <small>
                  {b.flavour.label} · {b.reviewMode}
                </small>
              </span>
            </div>
          ))}
          {!snapshot.discoveredAgents.length && (
            <p>
              No agents discovered. Connect the remote server (DAM) or switch to
              Bob Shell before assigning profiles.
            </p>
          )}
          <p>
            Need to create profiles, assign agents individually, edit
            permissions or limits, or inspect a full dry-run diff? Use the
            Registry tab.
          </p>
          <details>
            <summary>How much can agents do?</summary>
            {[
              'Observe authorized activity',
              'Suggest proposals on demand',
              'Develop changes for human merge',
              'Deliver approved low-risk changes',
              'Operate scheduled workflows',
            ].map((s, i) => (
              <p key={s}>
                {i} · {s}
              </p>
            ))}
            <p>
              For planning, allow the plan action, choose optional limits and
              allow two concurrent runs.
            </p>
          </details>
          {key && (
            <div className="intake-fact">
              <strong>
                Starter team staged · {desk.length} assigned · Develop (L2)
              </strong>
              <p>
                Validate the draft below to apply it now, or open Registry to
                inspect full policy previews and diffs.
              </p>
              {plan && (
                <>
                  <p>
                    {!plan.hasChanges
                      ? 'No changes detected.'
                      : canApply
                        ? `Ready to apply (revision ${plan.baseRevision} → ${plan.targetRevision}).`
                        : 'Apply blocked — fix the issues below or review in Registry.'}
                  </p>
                  {plan.violations.length > 0 && (
                    <ul>
                      {plan.violations.map((v, i) => (
                        <li key={`${v.code}-${i}`}>{v.message}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <div className="intake-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => preview(await api.plan(draft)))
                  }
                >
                  Dry-run plan
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy || !canApply}
                  onClick={() =>
                    void run(async () => {
                      await api.apply({ ...draft, idempotencyKey: key }, plan)
                      close()
                    })
                  }
                >
                  Apply starter team
                </button>
              </div>
            </div>
          )}
        </>
      )}
      <div className="intake-actions">
        <button type="button" className="btn" onClick={close}>
          {key ? 'Discard draft' : 'Skip for now'}
        </button>
        <button type="button" className="btn" onClick={registry}>
          Open Registry
        </button>
      </div>
    </div>
  )
}
