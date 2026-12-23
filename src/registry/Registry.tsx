import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  FlaskConical,
  Radio,
  Plus,
  ChevronRight,
  RotateCcw,
} from 'lucide-react'
import type {
  RegistrySnapshot,
  RegistryPlanDiff,
  RegistryPlanRequest,
  ProjectBindingConfig,
} from '../../contracts/registry-v1.ts'
import { planUnchangedReapplyFixture } from '../../contracts/registry-fixtures.ts'
import { Pixel } from '../office/presentation.tsx'
import { useInsideShell } from '../ui/AppHeader.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  applyEnabled,
  isRegistrySnapshot,
  isRegistryPlanDiff,
} from './validation.ts'
import {
  fixtureScenario,
  fixturePlan,
  scenarios,
  proposal,
  same,
  updatedFixture,
  type Scenario,
} from './fixtures.ts'
import { registryClient, RegistryError } from './client.ts'
import { Comparison, Policies } from './Comparison.tsx'
import {
  Editor,
  DecisionForm,
  title,
  type Decision,
  type Edit,
} from './Editors.tsx'

const UUID_LIKE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function safeProjectLabel(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim() ?? ''
  if (!trimmed || UUID_LIKE_RE.test(trimmed)) return fallback
  return trimmed
}

export function Registry({
  projectId,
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
  const setLive = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, change] = useState<Scenario>('Registry')
  const [version, reset] = useState(0)
  const showLegacyHeader = !insideShell || !live
  return (
    <div className="registry">
      {showLegacyHeader && (
        <div className="rg-header">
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
              <div className={'rg-mode ' + (live ? 'online' : '')}>
                {live ? <Radio /> : <FlaskConical />}
                <select
                  aria-label="Registry source"
                  autoFocus
                  value={live ? 'live' : 'fixture'}
                  onChange={(e) => setLive(e.target.value === 'live')}
                >
                  <option value="fixture">Fixture preview</option>
                  <option value="live">Live registry</option>
                </select>
              </div>
            </>
          )}
          {!live && (
            <label>
              Scenario
              <select
                aria-label="Registry scenario"
                value={scenario}
                onChange={(e) => change(e.target.value as Scenario)}
              >
                {scenarios.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <main>
        <Workspace
          key={(live ? `live-${projectId ?? ''}` : scenario) + version}
          live={live}
          projectId={live ? (projectId ?? '').trim() : ''}
          scenario={scenario}
          reload={() => reset((v) => v + 1)}
        />
      </main>
    </div>
  )
}

type Model = {
  snapshot: RegistrySnapshot
  draft: RegistryPlanRequest
  plan: RegistryPlanDiff | null
}
type Action = { kind: Decision['kind']; binding: ProjectBindingConfig }
const tabs = ['Bindings', 'Projects', 'Profiles', 'Retired'] as const
type Tab = (typeof tabs)[number]

function Workspace({
  live,
  projectId,
  scenario,
  reload,
}: {
  live: boolean
  projectId: string
  scenario: Scenario
  reload: () => void
}) {
  const [controller] = useState(() => new AbortController())
  const [api] = useState(() => registryClient(controller.signal))
  const [model, set] = useState<Model | null>(() => {
    if (live) return null
    const data = fixtureScenario(scenario)
    if (
      !isRegistrySnapshot(data.snapshot, 'fixture') ||
      (data.plan && !isRegistryPlanDiff(data.plan))
    )
      throw new Error('Invalid registry fixture')
    return data
  })
  const [tab, show] = useState<Tab>(
    !live && scenario === 'Retired binding' ? 'Retired' : 'Bindings',
  )
  const [edit, open] = useState<Edit | null>(null)
  const [action, confirm] = useState<Action | null>(null)
  const [busy, working] = useState(live)
  const [authRequired, setAuthRequired] = useState(false)
  const [error, fail] = useState('')
  const [message, tell] = useState('')
  const [requestKey, key] = useState('')
  const [showAllProjects, setShowAllProjects] = useState(false)

  useEffect(() => {
    setShowAllProjects(false)
  }, [projectId])
  const close = () => {
    open(null)
    confirm(null)
  }

  async function run(job: () => Promise<void>) {
    working(true)
    fail('')
    tell('')
    close()
    try {
      await job()
      setAuthRequired(false)
    } catch (e) {
      if (controller.signal.aborted) return
      const problem = e instanceof RegistryError ? e : new RegistryError(503)
      if (problem.status === 401 || problem.status === 403) {
        set(null)
        setAuthRequired(true)
      } else
        set(
          (old) =>
            old && {
              ...old,
              plan:
                problem.diff?.baseRevision === old.snapshot.revision
                  ? problem.diff
                  : null,
            },
        )
      fail(problem.message)
    } finally {
      working(false)
    }
  }
  async function load() {
    const snapshot = await api.load()
    const draft = proposal(snapshot)
    set({ snapshot, draft, plan: null })
    const plan = await api.plan(draft)
    set({ snapshot, draft, plan })
    key(crypto.randomUUID())
  }
  useEffect(() => {
    if (live) void run(load)
    return () => controller.abort()
  }, [live])
  const heading = (
    <div className="rg-heading rg-title">
      <div>
        <h1>
          Team registry{' '}
          {model && (
            <small>
              Revision {model.snapshot.revision}{' '}
              <HelpTip
                label="Registry revisions"
                content="Every applied plan increments the global Registry revision. Active runs keep their pinned revision so policy changes only affect future runs."
              />
            </small>
          )}
        </h1>
        <p>
          {live
            ? 'Live changes affect future runs.'
            : 'Offline preview · Changes stay in this view.'}
        </p>
      </div>
      <button className="btn" disabled={busy} onClick={reload}>
        <RotateCcw />
        {live ? 'Reload' : 'Reset'}
      </button>
    </div>
  )
  const status = (
    <>
      {heading}
      {error && !authRequired && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {live && authRequired && (
        <OwnerAuthPrompt
          title="Sign in to view live registry"
          description="Enter your local owner secret to inspect or update projects, profiles, and agent bindings."
          onSignedIn={() => {
            setAuthRequired(false)
            fail('')
            void run(load)
          }}
        />
      )}
      {busy && <p role="status">Checking registry…</p>}
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
    </>
  )
  if (!model) return status
  const { snapshot, draft, plan } = model
  const dirty = !same(draft, proposal(snapshot))
  const current = draft.bindings.filter((b) => b.status !== 'retired')
  const retired = draft.bindings.filter((b) => b.status === 'retired')
  const hasScopedProject = live && Boolean(projectId)
  const isFiltered = hasScopedProject && !showAllProjects
  const scopedProjectName = hasScopedProject
    ? safeProjectLabel(
        draft.projects.find((p) => p.id === projectId)?.name ??
          snapshot.projects.find((p) => p.id === projectId)?.name,
        'Selected project',
      )
    : ''
  const visibleBindings = isFiltered
    ? current.filter((b) => b.projectId === projectId)
    : current
  const visibleProjects = isFiltered
    ? draft.projects.filter((p) => p.id === projectId)
    : draft.projects
  const visibleRetired = isFiltered
    ? retired.filter((b) => b.projectId === projectId)
    : retired
  const views = {
    Bindings: visibleBindings,
    Projects: visibleProjects,
    Profiles: draft.profiles,
    Retired: visibleRetired,
  }
  const project = (id: string) => draft.projects.find((x) => x.id === id)
  const profile = (id: string) => draft.profiles.find((x) => x.id === id)
  const blocked = (b: ProjectBindingConfig) =>
    plan?.items.some(
      (item) =>
        item.id === b.bindingId && item.classification === 'blocked_isolation',
    ) || b.status === 'blocked_isolation'
  const previews =
    plan?.effectivePreviews ??
    (!live && !dirty ? planUnchangedReapplyFixture().effectivePreviews : [])

  function stage(next: RegistryPlanRequest) {
    set({ snapshot, draft: next, plan: null })
    close()
    fail('')
    tell('Draft staged. Run a plan to review the changes.')
  }
  function dryRun() {
    void run(async () => {
      const diff = live
        ? await api.plan(draft)
        : (plan ?? fixturePlan(snapshot, draft))
      set({ snapshot, draft, plan: diff })
      key(crypto.randomUUID())
    })
  }
  function finish(next: RegistrySnapshot) {
    const config = proposal(next)
    set({ snapshot: next, draft: config, plan: fixturePlan(next, config) })
  }
  function apply() {
    if (busy || !applyEnabled(plan) || plan.baseRevision !== snapshot.revision)
      return
    void run(async () => {
      if (live) {
        const result = await api.apply(
          { ...draft, idempotencyKey: requestKey },
          plan,
        )
        await load()
        tell(
          result.noOp
            ? 'No-op: revision unchanged'
            : 'Registry updated. Active runs keep their pinned revision.',
        )
      } else {
        finish(updatedFixture(snapshot, draft))
        tell('Applied in fixture preview only.')
      }
    })
  }
  function decide(decision: Decision) {
    if (!action || dirty || busy) return
    const id = action.binding.bindingId
    void run(async () => {
      if (live) {
        const common = {
          expectedRevision: snapshot.revision,
          idempotencyKey: crypto.randomUUID(),
        }
        if (decision.kind === 'retire')
          await api.retire(id, { ...common, reason: decision.reason })
        else
          await api.promote(id, {
            ...common,
            evidenceSummary: decision.evidenceSummary,
            missedDefects: decision.missedDefects,
            falsePositives: decision.falsePositives,
          })
        await load()
      } else {
        const bindings = draft.bindings.map((b): ProjectBindingConfig =>
          b.bindingId !== id
            ? b
            : decision.kind === 'retire'
              ? {
                  ...b,
                  status: 'retired',
                  retiredAt: new Date().toISOString(),
                  retirementReason: decision.reason,
                }
              : { ...b, reviewMode: 'active' },
        )
        finish(updatedFixture(snapshot, { ...draft, bindings }))
      }
      if (decision.kind === 'retire') show('Retired')
      tell(
        decision.kind === 'retire'
          ? 'Binding retired. History preserved.'
          : 'Reviewer promoted with owner approval.',
      )
    })
  }
  return (
    <>
      {status}
      <div className="rg-layout">
        <section className="rg-box rg-list">
          <div className="rg-tabs">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                title={
                  t === 'Retired'
                    ? 'Retired bindings kept for audit history (not revision history)'
                    : undefined
                }
                onClick={() => show(t)}
              >
                {t} <small>{views[t].length}</small>
              </button>
            ))}
          </div>
          {hasScopedProject && (
            <div style={{ padding: '0 0 10px' }}>
              <button
                type="button"
                className={
                  isFiltered ? 'wh-scope-pill active' : 'wh-scope-pill'
                }
                aria-pressed={isFiltered}
                onClick={() => setShowAllProjects((prev) => !prev)}
              >
                <span>
                  {isFiltered
                    ? `Filtered to ${scopedProjectName}`
                    : 'Showing all projects'}
                </span>
                <span className="wh-scope-pill-sep" aria-hidden="true">
                  ·
                </span>
                <span className="wh-scope-pill-action">
                  {isFiltered ? 'Show all' : `Filter to ${scopedProjectName}`}
                </span>
              </button>
            </div>
          )}
          {tab !== 'Retired' && (
            <div className="rg-heading">
              <h2>
                {tab === 'Bindings'
                  ? 'Project bindings'
                  : tab === 'Projects'
                    ? 'Projects'
                    : 'Shared profiles'}
              </h2>
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  open({
                    kind:
                      tab === 'Bindings'
                        ? 'binding'
                        : tab === 'Projects'
                          ? 'project'
                          : 'profile',
                  })
                }
              >
                <Plus />
                New{' '}
                {tab === 'Bindings'
                  ? 'binding'
                  : tab === 'Projects'
                    ? 'project'
                    : 'profile'}
              </button>
            </div>
          )}
          {tab === 'Projects' &&
            visibleProjects.map((p) => (
              <button
                disabled={busy}
                key={p.id}
                className="rg-record"
                title={p.id}
                onClick={() => open({ kind: 'project', item: p })}
              >
                <span>
                  <b>{p.name}</b>
                  <small>
                    Registry rev {snapshot.revision}
                    {p.revision !== snapshot.revision &&
                      ` (project rev ${p.revision})`}
                  </small>
                  <small>
                    Autonomy {p.autonomyLevel} · {title(p.riskTier)} risk · {p.limits.maxSpendUsd ? '$'+p.limits.maxSpendUsd+' cap' : 'No spend cap'}
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
          {tab === 'Profiles' &&
            draft.profiles.map((p, i) => {
              const activeBindings = current.filter((b) => b.profileId === p.id)
              const boundToScoped = hasScopedProject
                ? activeBindings.some((b) => b.projectId === projectId)
                : false
              const projectNames = [
                ...new Set(
                  activeBindings.map(
                    (b) => project(b.projectId)?.name ?? b.projectId,
                  ),
                ),
              ]
              const projectSummary =
                projectNames.length === 0
                  ? 'No active projects'
                  : projectNames.length === 1
                    ? projectNames[0]
                    : `${projectNames.length} projects`
              return (
                <button
                  disabled={busy}
                  key={p.id}
                  className="rg-record"
                  title={
                    projectNames.length > 1
                      ? `${p.id} · ${projectNames.join(', ')}`
                      : p.id
                  }
                  onClick={() => open({ kind: 'profile', item: p })}
                >
                  <span className="avatar">
                    <Pixel look={i + 1} />
                  </span>
                  <span>
                    <b>{p.name}</b> · {title(p.defaultRole)}
                    {hasScopedProject && (
                      <>
                        {' '}
                        <span
                          className={boundToScoped ? 'rg-tag ok' : 'rg-tag'}
                        >
                          {boundToScoped
                            ? `In ${scopedProjectName}`
                            : 'Not in project'}
                        </span>
                      </>
                    )}
                    <small>
                      {title(p.preset)} · Personality v{p.personality.version} ·{' '}
                      {p.skills.length} skills
                    </small>
                    <small>
                      {projectSummary} · {activeBindings.length}/
                      {p.maxConcurrentRuns} parallel{' '}
                      {p.maxConcurrentRuns === 1 ? 'slot' : 'slots'} ·{' '}
                      {p.reservedReviewPercent}% review reserve
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              )
            })}
          {tab === 'Bindings' &&
            visibleBindings.map((b) => (
              <article key={b.bindingId} className="rg-binding">
                <button
                  disabled={busy}
                  className="rg-record"
                  onClick={() => open({ kind: 'binding', item: b })}
                >
                  <span className="avatar">
                    <Pixel
                      look={
                        draft.profiles.findIndex((p) => p.id === b.profileId) +
                        1
                      }
                    />
                  </span>
                  <span>
                    <b>{profile(b.profileId)?.name}</b> ·{' '}
                    {project(b.projectId)?.name}
                    <small>
                      {title(b.role)} · {b.flavour.label} · v{b.flavour.version}
                    </small>
                    <small>{b.damAgentId}</small>
                  </span>
                  <ChevronRight />
                </button>
                <div className="rg-line">
                  {blocked(b) ? (
                    <span className="rg-tag bad">Blocked isolation</span>
                  ) : !same(
                      b,
                      snapshot.bindings.find(
                        (old) => old.bindingId === b.bindingId,
                      ),
                    ) ? (
                    <span className="rg-tag update">Draft</span>
                  ) : (
                    <span className="rg-tag ok">Active</span>
                  )}
                  <span className="rg-tag">{title(b.reviewMode)} review</span>
                  <HelpTip
                    label="Shadow vs Active review mode"
                    content="Shadow reviewers leave advisory notes with no vote. Active reviewers count toward the 2 independent approvals required for non-fast-path PRs."
                  />
                  {b.reviewMode === 'shadow' && !blocked(b) && (
                    <button
                      disabled={busy || dirty}
                      title={
                        dirty
                          ? 'Apply or reset staged draft changes before promoting'
                          : undefined
                      }
                      onClick={() => confirm({ kind: 'promote', binding: b })}
                    >
                      Promote
                    </button>
                  )}
                  <button
                    disabled={busy || dirty}
                    title={
                      dirty
                        ? 'Apply or reset staged draft changes before retiring'
                        : undefined
                    }
                    onClick={() => confirm({ kind: 'retire', binding: b })}
                  >
                    Retire
                  </button>
                  {dirty && (
                    <small style={{ color: 'var(--secondary)' }}>
                      Apply or reset draft to promote/retire
                    </small>
                  )}
                </div>
              </article>
            ))}
          {tab === 'Retired' && (
            <>
              <h2>Retired bindings</h2>
              <p className="empty">
                Bindings retired from active projects stay here for audit
                history.
              </p>
              {visibleRetired.map((b) => (
                <article key={b.bindingId} className="rg-history" title={b.bindingId}>
                  <h3>
                    {profile(b.profileId)?.name} · {project(b.projectId)?.name}{' '}
                    <span className="rg-tag">Retired</span>
                  </h3>
                  <small>
                    {title(b.role)} · {title(b.flavour.label)} · Pinned r
                    {b.pinnedRevision}
                  </small>
                  <p>{b.retirementReason}</p>
                  <Timestamp value={b.retiredAt} />
                </article>
              ))}
              {!visibleRetired.length && (
                <p className="empty">
                  {isFiltered
                    ? `No retired bindings for ${scopedProjectName}.`
                    : 'No retired bindings.'}
                </p>
              )}
            </>
          )}
          {!views[tab].length && tab !== 'Retired' && (
            <p className="empty">No {tab.toLowerCase()}.</p>
          )}
        </section>
        <div className="rg-review">
          <Comparison
            draft={draft}
            plan={plan}
            busy={busy}
            dryRun={dryRun}
            apply={apply}
          />
          <Policies draft={draft} previews={previews} />
        </div>
      </div>
      {edit && <Editor {...{ edit, draft, snapshot, stage, close }} />}
      {action && (
        <DecisionForm
          {...action}
          label={`${profile(action.binding.profileId)?.name ?? action.binding.profileId} · ${project(action.binding.projectId)?.name ?? action.binding.projectId}`}
          decide={decide}
          close={close}
        />
      )}
    </>
  )
}
