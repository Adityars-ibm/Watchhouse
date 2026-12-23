import { useState, type FormEvent, type ReactNode } from 'react'
import type {
  RegistryPlanRequest,
  RegistrySnapshot,
  ProjectConfig,
  ProfileConfig,
  ProjectBindingConfig,
  CredentialRef,
  RegistryRole,
  PersonaPreset,
  AutonomyLevel,
} from '../../contracts/registry-v1.ts'
import { Dialog } from '../office/presentation.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import {
  roles,
  presets,
  credentialKinds,
  isPlanRequest,
  safeRefInput,
} from './validation.ts'

export type Edit =
  | { kind: 'project'; item?: ProjectConfig }
  | { kind: 'profile'; item?: ProfileConfig }
  | { kind: 'binding'; item?: ProjectBindingConfig }
export type Decision =
  | { kind: 'retire'; reason: string }
  | {
      kind: 'promote'
      evidenceSummary: string
      missedDefects: number
      falsePositives: number
    }
type Save = (draft: RegistryPlanRequest) => void
const levels = ['Observe', 'Suggest', 'Develop', 'Deliver', 'Operate']
export const title = (v: string) =>
  v === 'qa' || v === 'ui'
    ? v.toUpperCase()
    : v.replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase())

const CANONICAL_ACTIONS = [
  'observe',
  'plan',
  'implement',
  'review',
  'publish',
  'queue',
] as const
const actionDescriptions: Record<string, string> = {
  observe: 'Read-only status and telemetry',
  plan: 'Create specs, design rooms, and plans',
  implement: 'Edit code and run tests',
  review: 'Review changes and record verdicts',
  publish: 'Open draft GitHub issues and PRs',
  queue: 'Queue follow-up tasks and work items',
}
function uniqueStrings(items: readonly string[]) {
  return [...new Set(items.filter(Boolean))]
}
function ActionCheckboxes({
  label,
  options,
  selected,
  onChange,
  projectAllowed,
  helper,
}: {
  label: string
  options: readonly string[]
  selected: readonly string[]
  onChange: (next: string[]) => void
  projectAllowed?: readonly string[]
  helper?: ReactNode
}) {
  const allowedSet = projectAllowed ? new Set(projectAllowed) : null
  return (
    <fieldset>
      <legend>{label}</legend>
      {helper && (
        <p className="empty" style={{ marginTop: 0, marginBottom: 8 }}>
          {helper}
        </p>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 6,
        }}
      >
        {options.map((action) => {
          const checked = selected.includes(action)
          const exceedsProject = Boolean(
            allowedSet && !allowedSet.has(action),
          )
          return (
            <label
              key={action}
              className="rg-choice"
              style={{
                margin: 0,
                alignItems: 'flex-start',
                opacity: exceedsProject && !checked ? 0.55 : 1,
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={exceedsProject && !checked}
                onChange={(e) => {
                  const next = e.target.checked
                    ? uniqueStrings([...selected, action])
                    : selected.filter((a) => a !== action)
                  onChange(next)
                }}
              />
              <span>
                {title(action)}
                {actionDescriptions[action] && (
                  <small>{actionDescriptions[action]}</small>
                )}
                {exceedsProject && checked && (
                  <small style={{ color: '#ffb197' }}>
                    Exceeds project allowed actions
                  </small>
                )}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
function Field({
  name,
  label,
  value,
  optional,
  numeric,
  max,
  step,
  placeholder,
  reference,
  multi,
  locked,
}: {
  name: string
  label: string
  value?: string | number
  optional?: boolean
  numeric?: boolean
  max?: number
  step?: number | 'any'
  placeholder?: string
  reference?: boolean
  multi?: boolean
  locked?: boolean
}) {
  const props = {
    name,
    defaultValue: value,
    required: !optional,
    readOnly: locked,
    placeholder,
  }
  return (
    <label>
      {label}
      {multi ? (
        <textarea {...props} />
      ) : (
        <input
          {...props}
          type={numeric ? 'number' : 'text'}
          min={numeric ? 0 : undefined}
          max={max}
          step={
            step ??
            (numeric && name === 'maxSpendUsd'
              ? 'any'
              : numeric && name === 'maxTokens'
                ? 1
                : undefined)
          }
          autoComplete="off"
          spellCheck={!reference}
          onChange={(e) => {
            if (!reference) return
            const input = e.currentTarget
            if (!safeRefInput(input.value)) {
              input.value = ''
              input.setCustomValidity('Enter a provider reference only.')
              input.reportValidity()
            } else input.setCustomValidity('')
          }}
        />
      )}
    </label>
  )
}
function Choice({
  name,
  label,
  options,
  value,
  onChange,
}: {
  name: string
  label: string
  options: readonly string[]
  value?: string
  onChange?: (v: string) => void
}) {
  return (
    <label>
      {label}
      <select
        name={name}
        defaultValue={value}
        onChange={(e) => onChange?.(e.target.value)}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {title(o)}
          </option>
        ))}
      </select>
    </label>
  )
}
function Form({
  children,
  submit,
  button = 'Stage changes',
}: {
  children: ReactNode
  submit: (data: FormData) => void
  button?: string
}) {
  function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    submit(new FormData(e.currentTarget))
  }
  return (
    <form className="rg-form" onSubmit={handle}>
      {children}
      <button className="btn primary">{button}</button>
    </form>
  )
}
const read = (data: FormData, name: string) =>
  String(data.get(name) ?? '').trim()
const list = (value: string) =>
  value
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
function upsert<T>(rows: T[], old: T | undefined, value: T) {
  return old ? rows.map((x) => (x === old ? value : x)) : [...rows, value]
}
function Identity({ item }: { item?: ProjectConfig | ProfileConfig }) {
  return (
    <div className="rg-pair">
      <Field name="id" label="Stable ID" value={item?.id} locked={!!item} />
      <Field name="name" label="Name" value={item?.name} />
    </div>
  )
}
function ProjectForm({
  item,
  draft,
  save,
}: {
  item?: ProjectConfig
  draft: RegistryPlanRequest
  save: Save
}) {
  const [refs, setRefs] = useState(
    (item?.credentialRefs ?? []).map((ref, key) => ({ ref, key })),
  )
  const limits = item?.limits
  const initialActions = limits?.allowedActions ?? ['observe']
  const actionOptions = uniqueStrings([...CANONICAL_ACTIONS, ...initialActions])
  const [selectedActions, setSelectedActions] = useState<string[]>(initialActions)
  return (
    <Form
      submit={(data) => {
        const get = (k: string) => read(data, k)
        const value: ProjectConfig = {
          id: get('id'),
          name: get('name'),
          revision: item?.revision ?? 0,
          riskTier: get('risk') as ProjectConfig['riskTier'],
          autonomyLevel: Number(get('level')) as AutonomyLevel,
          limits: {
            maxTokens: Number(get('maxTokens')),
            maxSpendUsd: Number(get('maxSpendUsd')),
            maxConcurrentRuns: Number(get('runs')),
            allowedActions: actionOptions.filter((a) =>
              selectedActions.includes(a),
            ),
            requiredEvidence: list(get('evidence')),
          },
          credentialRefs: refs.map(({ key }) => ({
            id: get('ref' + key),
            kind: get('kind' + key) as CredentialRef['kind'],
            providerRef: get('provider' + key),
            scope: get('scope' + key),
          })),
        }
        save({ ...draft, projects: upsert(draft.projects, item, value) })
      }}
    >
      <Identity item={item} />
      <div className="rg-pair">
        <label>
          <span>
            Autonomy level{' '}
            <HelpTip
              label="Autonomy levels"
              content="L0 Observe (read-only) · L1 Suggest (plans on demand) · L2 Develop (changes for human merge) · L3 Deliver (approved low-risk changes) · L4 Operate (scheduled workflows)."
            />
          </span>
          <select name="level" defaultValue={item?.autonomyLevel ?? 0}>
            {levels.map((v, i) => (
              <option key={v} value={i}>
                {i} · {v}
              </option>
            ))}
          </select>
        </label>
        <Choice
          name="risk"
          label="Risk tier"
          options={['low', 'medium', 'high']}
          value={item?.riskTier}
        />
      </div>
      <h3>
        Project limits{' '}
        <HelpTip
          label="Spend and token caps"
          content="0 means uncapped (no limit enforced). A positive value enforces a hard ceiling across runs in this project."
        />
      </h3>
      <p>Zero means no cap for spend or tokens.</p>
      <div className="rg-pair">
        <Field
          name="maxSpendUsd"
          numeric
          label="Spend cap (USD)"
          value={limits?.maxSpendUsd ?? 0}
        />
        <Field
          name="maxTokens"
          numeric
          label="Token cap"
          value={limits?.maxTokens ?? 0}
        />
      </div>
      <Field
        name="runs"
        numeric
        label="Concurrent runs"
        value={limits?.maxConcurrentRuns ?? 1}
      />
      <ActionCheckboxes
        label="Allowed actions"
        options={actionOptions}
        selected={selectedActions}
        onChange={setSelectedActions}
        helper={
          <>
            <HelpTip
              label="Allowed actions"
              content="Grants control what this project may do: observe, plan, implement, review, publish (draft GitHub issues/PRs), and queue. Bindings can narrow these grants but never widen them."
            />{' '}
            Select the grants this project allows. Bindings can narrow grants
            but never widen them.
          </>
        }
      />
      <Field
        name="evidence"
        label="Required evidence (comma separated)"
        optional
        value={limits?.requiredEvidence.join(', ')}
      />
      <h3>
        Credential references{' '}
        <span className="rg-tag">Optional / Local runtime</span>
      </h3>
      <p>
        Reference an existing provider connection by name or ID. Never enter a
        token, API key, or password. Optional for local runtimes.
      </p>
      <TechDetails label="Reference format example">
        <p>
          Example provider URI format: <code>dam://conn/atlas-observer</code>
        </p>
      </TechDetails>
      {refs.map(({ key, ref }) => (
        <fieldset key={key}>
          <legend>Reference {key + 1}</legend>
          <div className="rg-pair">
            <Field
              name={'ref' + key}
              label="Reference ID"
              value={ref.id}
              reference
            />
            <Choice
              name={'kind' + key}
              label="Kind"
              options={credentialKinds}
              value={ref.kind}
            />
          </div>
          <Field
            name={'provider' + key}
            label="Provider reference"
            value={ref.providerRef}
            reference
          />
          <Field
            name={'scope' + key}
            label="Scope"
            value={ref.scope}
            reference
          />
          <button
            type="button"
            className="btn"
            onClick={() => setRefs(refs.filter((x) => x.key !== key))}
          >
            Remove reference
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="btn"
        onClick={() =>
          setRefs([
            ...refs,
            {
              key: (refs.at(-1)?.key ?? -1) + 1,
              ref: {
                kind: 'dam_connection',
                id: '',
                scope: '',
                providerRef: '',
              },
            },
          ])
        }
      >
        Add reference
      </button>
    </Form>
  )
}

function ProfileForm({
  item,
  draft,
  save,
  skills,
}: {
  item?: ProfileConfig
  draft: RegistryPlanRequest
  save: Save
  skills: RegistrySnapshot['skills']
}) {
  const p = item?.personality
  const [preset, setPreset] = useState<string>(item?.preset ?? 'balanced')
  const catalog = [
    ...(item?.skills ?? []),
    ...skills.filter(
      (s) =>
        !item?.skills.some((x) => x.id === s.id && x.version === s.version),
    ),
  ]
  return (
    <Form
      submit={(data) => {
        const get = (k: string) => read(data, k)
        const value: ProfileConfig = {
          id: get('id'),
          name: get('name'),
          revision: item?.revision ?? 0,
          defaultRole: get('role') as RegistryRole,
          preset: get('preset') as PersonaPreset,
          personality: {
            version: get('version'),
            voice: get('voice'),
            values: list(get('values')),
            workingStyle: get('style'),
            reviewLens: get('lens'),
            escalationCues: list(get('cues')),
          },
          maxConcurrentRuns: Number(get('runs')),
          reservedReviewPercent: Number(get('reserved')),
          skills: catalog.filter((_, i) => data.has('skill' + i)),
        }
        save({ ...draft, profiles: upsert(draft.profiles, item, value) })
      }}
    >
      <Identity item={item} />
      <div className="rg-pair">
        <Choice
          name="role"
          label="Default role"
          options={roles}
          value={item?.defaultRole}
        />
        <Choice
          name="preset"
          label="Preset"
          options={presets}
          value={preset}
          onChange={setPreset}
        />
      </div>
      {preset === 'fast' && (
        <p className="notice" role="status">
          Fast is restricted to reversible experiments. High-risk or
          irreversible work will be rejected.
        </p>
      )}
      <h3>Personality</h3>
      <Field
        name="version"
        label="Personality version"
        value={p?.version ?? '1'}
      />
      <Field name="voice" label="Voice" value={p?.voice} />
      <Field
        name="values"
        label="Values (comma separated)"
        value={p?.values.join(', ')}
        optional
      />
      <Field name="style" label="Working style" value={p?.workingStyle} />
      <Field name="lens" label="Review lens" value={p?.reviewLens} />
      <Field
        name="cues"
        label="Escalation cues (comma separated)"
        value={p?.escalationCues.join(', ')}
        optional
      />
      <div className="rg-pair">
        <Field
          name="runs"
          label="Concurrent runs"
          numeric
          value={item?.maxConcurrentRuns ?? 1}
        />
        <Field
          name="reserved"
          label="Review reserve (%)"
          numeric
          max={100}
          value={item?.reservedReviewPercent ?? 0}
        />
      </div>
      <h3>Versioned skills</h3>
      {catalog.length === 0 && (
        <p className="empty">No versioned skills attached yet.</p>
      )}
      {catalog.map((s, i) => (
        <label className="rg-choice" key={s.id + ':' + s.version}>
          <input
            type="checkbox"
            name={'skill' + i}
            defaultChecked={item?.skills.includes(s)}
          />
          <span>
            {s.name} · v{s.version}
            <small>{s.summary}</small>
            <span className="rg-tag">
              {s.hasExample ? 'Example' : 'No example'}
            </span>{' '}
            <span className="rg-tag">
              {s.hasRegressionTest ? 'Regression test' : 'No regression test'}
            </span>
          </span>
        </label>
      ))}
    </Form>
  )
}

function BindingForm({
  item: b,
  draft,
  agents,
  save,
}: {
  item?: ProjectBindingConfig
  draft: RegistryPlanRequest
  agents: RegistrySnapshot['discoveredAgents']
  save: Save
}) {
  const f = b?.flavour,
    i = b?.isolation
  const [restricted, restrict] = useState(!!f?.restrictActionsTo)
  const [selectedProjectId, setSelectedProjectId] = useState(
    b?.projectId ?? draft.projects[0]?.id ?? '',
  )
  const [restrictedActions, setRestrictedActions] = useState<string[]>(
    f?.restrictActionsTo ?? [],
  )
  const [capError, setCapError] = useState('')
  const [role, setRole] = useState<string>(
    b?.role ?? draft.profiles[0]?.defaultRole,
  )
  const [profileId, setProfile] = useState(
    b?.profileId ?? draft.profiles[0]?.id,
  )
  const selectedProject = draft.projects.find((p) => p.id === selectedProjectId)
  const bindingActionOptions = uniqueStrings([
    ...(selectedProject?.limits.allowedActions ?? CANONICAL_ACTIONS),
    ...(f?.restrictActionsTo ?? []),
    ...restrictedActions,
  ])
  const profile = draft.profiles.find((p) => p.id === profileId)
  const shadow =
    b?.reviewMode === 'shadow' ||
    ((!b || b.role !== role) && ['qa', 'security'].includes(role))
  return (
    <Form
      submit={(data) => {
        const get = (k: string) => read(data, k)
        const rawSpend = get('maxSpendUsd')
        const rawTokens = get('maxTokens')
        const spendNum = rawSpend === '' ? undefined : Number(rawSpend)
        const tokenNum = rawTokens === '' ? undefined : Number(rawTokens)
        if (
          spendNum !== undefined &&
          (!Number.isFinite(spendNum) || spendNum <= 0)
        ) {
          setCapError(
            'Spend cap must be a positive USD amount, or leave blank to inherit the project limit.',
          )
          return
        }
        if (
          tokenNum !== undefined &&
          (!Number.isSafeInteger(tokenNum) || tokenNum <= 0)
        ) {
          setCapError(
            'Token cap must be a positive whole number, or leave blank to inherit the project limit.',
          )
          return
        }
        setCapError('')
        const value: ProjectBindingConfig = {
          bindingId: get('id'),
          projectId: get('project'),
          profileId,
          damAgentId: get('agent'),
          role: role as RegistryRole,
          reviewMode: shadow
            ? 'shadow'
            : (get('review') as ProjectBindingConfig['reviewMode']),
          status: b?.status ?? 'active',
          pinnedRevision: b?.pinnedRevision ?? draft.expectedRevision,
          retiredAt: null,
          retirementReason: null,
          flavour: {
            id: get('flavour'),
            version: get('version'),
            label: get('label'),
            additionalEvidence: list(get('evidence')),
            instructionsSummary: get('instructions'),
            ...(data.has('reversible')
              ? { reversibleOnly: true }
              : f?.reversibleOnly !== undefined
                ? { reversibleOnly: false }
                : {}),
            ...(restricted
              ? {
                  restrictActionsTo: bindingActionOptions.filter((a) =>
                    restrictedActions.includes(a),
                  ),
                }
              : {}),
            ...(spendNum !== undefined ? { maxSpendUsd: spendNum } : {}),
            ...(tokenNum !== undefined ? { maxTokens: tokenNum } : {}),
          },
          isolation: {
            boundaryId: get('boundary'),
            workspaceType: get(
              'workspace',
            ) as ProjectBindingConfig['isolation']['workspaceType'],
            credentialBoundary: get('credential') as 'shared' | 'isolated',
            proof: get('proof') || null,
            verified: data.has('verified'),
          },
        }
        save({ ...draft, bindings: upsert(draft.bindings, b, value) })
      }}
    >
      <Field name="id" label="Binding ID" value={b?.bindingId} locked={!!b} />
      <div className="rg-pair">
        <label>
          Project
          <select
            name="project"
            value={selectedProjectId}
            required
            onChange={(e) => setSelectedProjectId(e.target.value)}
          >
            {draft.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Shared profile
          <select
            name="profile"
            value={profileId}
            required
            onChange={(e) => {
              setProfile(e.target.value)
              const next = draft.profiles.find((p) => p.id === e.target.value)
              if (next) setRole(next.defaultRole)
            }}
          >
            {draft.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset>
        <legend>Discovered DAM agents</legend>
        {b && !agents.some((a) => a.damAgentId === b.damAgentId) && (
          <label className="rg-choice">
            <input
              type="radio"
              name="agent"
              value={b.damAgentId}
              defaultChecked
              required
            />
            Current · {b.damAgentId}
          </label>
        )}
        {!agents.length && <p>No new agents discovered.</p>}
        {agents.map((a) => {
          const bound =
            a.alreadyBoundToProjectId ??
            draft.bindings.find(
              (x) =>
                x !== b &&
                x.status !== 'retired' &&
                x.damAgentId === a.damAgentId,
            )?.projectId
          const boundProjectName = bound
            ? (draft.projects.find((p) => p.id === bound)?.name ?? bound)
            : null
          const current = b?.damAgentId === a.damAgentId
          return (
            <label key={a.damAgentId} className="rg-choice">
              <input
                type="radio"
                name="agent"
                value={a.damAgentId}
                required
                defaultChecked={current}
                disabled={!current && !!(bound || a.disabled || a.overBudget)}
              />
              <span>
                {a.displayLabel}
                <small>{a.damAgentId}</small>
                <span className="rg-tag" title={bound || undefined}>
                  {boundProjectName
                    ? 'Bound to ' + boundProjectName
                    : 'Unbound'}
                </span>
                {a.disabled && <span className="rg-tag bad">Disabled</span>}
                {a.overBudget && (
                  <span className="rg-tag bad">Over budget</span>
                )}
              </span>
            </label>
          )
        })}
      </fieldset>
      <div className="rg-pair">
        <label>
          Role
          <select
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {title(r)}
              </option>
            ))}
          </select>
        </label>
        <Choice
          key={String(shadow)}
          name="review"
          label="Review mode"
          options={shadow ? ['shadow'] : ['shadow', 'active']}
          value={b?.reviewMode ?? 'shadow'}
        />
      </div>
      {shadow && (
        <div className="rg-note">
          Shadow reviews carry no vote. Promotion requires a separate owner
          decision with evaluation results.{' '}
          <HelpTip
            label="Shadow vs Active review mode"
            content="Shadow reviewers leave advisory notes without affecting merge approval. Active reviewers count toward the 2 independent approvals required for non-fast-path PRs."
          />
        </div>
      )}
      {profile?.preset === 'fast' && (
        <p className="notice">
          Fast requires reversible work outside high-risk projects.
        </p>
      )}
      <h3>Assignment flavour</h3>
      <div className="rg-pair">
        <Field name="flavour" label="Flavour ID" value={f?.id} />
        <Field name="version" label="Version" value={f?.version ?? '1.0.0'} />
      </div>
      <Field name="label" label="Flavour label" value={f?.label} />
      <Field
        name="instructions"
        label="Instruction summary"
        multi
        value={f?.instructionsSummary}
      />
      <Field
        name="evidence"
        label="Additional evidence (comma separated)"
        optional
        value={f?.additionalEvidence.join(', ')}
      />
      <label className="rg-choice">
        <input
          type="checkbox"
          name="reversible"
          defaultChecked={f?.reversibleOnly}
        />
        Reversible tasks only
      </label>
      <label className="rg-choice">
        <input
          type="checkbox"
          checked={restricted}
          onChange={(e) => restrict(e.target.checked)}
        />
        Restrict actions
      </label>
      {restricted && (
        <ActionCheckboxes
          label="Allowed subset"
          options={bindingActionOptions}
          selected={restrictedActions}
          onChange={setRestrictedActions}
          projectAllowed={selectedProject?.limits.allowedActions}
          helper="Select the permitted subset for this binding. Leaving all unchecked denies all actions."
        />
      )}
      <p>
        Leave blank to inherit project limits. Enter a positive number to set a
        tighter cap for this binding.
      </p>
      {f?.maxSpendUsd === 0 && (
        <p className="notice" role="status">
          Previous saved spend cap was 0; leaving it blank inherits the project
          limit.
        </p>
      )}
      {capError && (
        <p role="alert" className="notice">
          {capError}
        </p>
      )}
      <div className="rg-pair">
        <Field
          name="maxSpendUsd"
          numeric
          optional
          step="any"
          label="Spend cap (USD)"
          placeholder="Inherit project limit"
          value={
            f?.maxSpendUsd !== undefined && f.maxSpendUsd > 0
              ? f.maxSpendUsd
              : ''
          }
        />
        <Field
          name="maxTokens"
          numeric
          optional
          step={1}
          label="Token cap"
          placeholder="Inherit project limit"
          value={
            f?.maxTokens !== undefined && f.maxTokens > 0 ? f.maxTokens : ''
          }
        />
      </div>
      <h3>
        Isolation attestation{' '}
        <HelpTip
          label="Isolation evidence"
          content="Confirms each bound agent uses its own workspace boundary and project-isolated credentials. Local Bob Shell runtimes can note the local sandbox."
        />
      </h3>
      <Field name="boundary" label="Boundary ID" value={i?.boundaryId} />
      <div className="rg-pair">
        <Choice
          name="workspace"
          label="Workspace"
          options={['container', 'sandbox', 'shared_workspace']}
          value={i?.workspaceType}
        />
        <Choice
          name="credential"
          label="Credential boundary"
          options={['isolated', 'shared']}
          value={i?.credentialBoundary}
        />
      </div>
      <Field
        name="proof"
        label="Proof reference"
        optional
        value={i?.proof ?? ''}
      />
      <label className="rg-choice">
        <input name="verified" type="checkbox" defaultChecked={i?.verified} />
        Isolation verified
      </label>
    </Form>
  )
}

export function Editor({
  edit,
  draft,
  snapshot,
  stage,
  close,
}: {
  edit: Edit
  draft: RegistryPlanRequest
  snapshot: RegistrySnapshot
  stage: Save
  close: () => void
}) {
  const [invalid, setInvalid] = useState(false)
  const save: Save = (next) => {
    if (!isPlanRequest(next)) return setInvalid(true)
    stage(next)
  }
  return (
    <Dialog title={(edit.item ? 'Edit ' : 'New ') + edit.kind} close={close}>
      {edit.kind === 'project' ? (
        <ProjectForm item={edit.item} {...{ draft, save }} />
      ) : edit.kind === 'profile' ? (
        <ProfileForm
          item={edit.item}
          skills={snapshot.skills}
          {...{ draft, save }}
        />
      ) : (
        <BindingForm
          item={edit.item}
          agents={snapshot.discoveredAgents}
          {...{ draft, save }}
        />
      )}
      {invalid && (
        <p role="alert">
          Check required fields, unique IDs and provider reference paths. Select
          an eligible agent for each binding.
        </p>
      )}
    </Dialog>
  )
}

export function DecisionForm({
  kind,
  binding,
  label,
  decide,
  close,
}: {
  kind: Decision['kind']
  binding: ProjectBindingConfig
  label?: string
  decide: (d: Decision) => void
  close: () => void
}) {
  const retire = kind === 'retire'
  return (
    <Dialog
      title={retire ? 'Retire binding' : 'Promote reviewer'}
      close={close}
    >
      <div className="rg-note" title={binding.bindingId}>
        {label ?? binding.bindingId} ·{' '}
        {retire
          ? 'Stops future assignments and keeps this record in Retired bindings.'
          : 'Active reviewers can vote (2 independent approvals required for non-fast-path PRs). Review the evaluation before approving.'}{' '}
        {!retire && (
          <HelpTip
            label="Promotion criteria"
            content="Record evaluation evidence covering missed defects and false positives from Shadow reviews before promoting a reviewer to Active voting status."
          />
        )}
      </div>
      <Form
        button={retire ? 'Confirm retirement' : 'Approve promotion'}
        submit={(data) => {
          const evidence = read(data, 'evidence')
          if (!evidence) return
          decide(
            retire
              ? { kind, reason: evidence }
              : {
                  kind,
                  evidenceSummary: evidence,
                  missedDefects: Number(data.get('missed')),
                  falsePositives: Number(data.get('false')),
                },
          )
        }}
      >
        <Field
          name="evidence"
          multi
          label={retire ? 'Retirement reason' : 'Evaluation evidence'}
        />
        {!retire && (
          <div className="rg-pair">
            <Field name="missed" numeric label="Missed defects" />
            <Field numeric name="false" label="False positives" />
          </div>
        )}
      </Form>
    </Dialog>
  )
}
