import { useState } from 'react'
import { GitCompareArrows, Layers3 } from 'lucide-react'
import type {
  EffectivePolicyPreview,
  PlanDiffItem,
  RegistryPlanRequest,
  RegistryPlanDiff,
} from '../../contracts/registry-v1.ts'
import { applyEnabled } from './validation.ts'
import { title } from './Editors.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'

function buildNameLookup(draft?: RegistryPlanRequest) {
  const projects = new Map<string, string>()
  const profiles = new Map<string, string>()
  const bindings = new Map<string, string>()
  if (draft) {
    for (const p of draft.projects) projects.set(p.id, p.name)
    for (const p of draft.profiles) profiles.set(p.id, p.name)
    for (const b of draft.bindings) {
      const profileName = profiles.get(b.profileId) ?? b.profileId
      const projectName = projects.get(b.projectId) ?? b.projectId
      bindings.set(b.bindingId, `${profileName} · ${projectName} (${title(b.role)})`)
    }
  }
  const projectName = (id: string) => projects.get(id) ?? id
  const profileName = (id: string) => profiles.get(id) ?? id
  const bindingName = (id: string) => bindings.get(id) ?? id
  const entityName = (kind: PlanDiffItem['kind'], id: string) => {
    if (kind === 'project') return projectName(id)
    if (kind === 'profile') return profileName(id)
    return bindingName(id)
  }
  const humanize = (text: string) => {
    let out = text
    for (const [id, label] of bindings) {
      if (out.includes(id)) out = out.replaceAll(id, label)
    }
    for (const [id, label] of projects) {
      if (out.includes(id)) out = out.replaceAll(id, label)
    }
    for (const [id, label] of profiles) {
      if (out.includes(id)) out = out.replaceAll(id, label)
    }
    return out
  }
  return { projectName, profileName, bindingName, entityName, humanize }
}

function arrayDelta(before: unknown, after: unknown): string | null {
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    !before.every((v) => typeof v === 'string') ||
    !after.every((v) => typeof v === 'string')
  ) {
    return null
  }
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  const added = after.filter((v) => !beforeSet.has(v))
  const removed = before.filter((v) => !afterSet.has(v))
  if (added.length === 0 && removed.length === 0) return null
  const parts: string[] = []
  if (added.length > 0) parts.push(`added: ${added.join(', ')}`)
  if (removed.length > 0) parts.push(`removed: ${removed.join(', ')}`)
  return parts.join('; ')
}

function summarizeValue(value: unknown): string {
  if (value == null) return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return value.toLocaleString('en-US')
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None'
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return value.map(summarizeValue).join(', ')
    }
    return `${value.length} item${value.length === 1 ? '' : 's'}`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return 'None'
    return entries
      .map(([k, v]) => {
        const label = k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())
        if (v && typeof v === 'object') {
          if (Array.isArray(v)) {
            return `${label}: ${summarizeValue(v)}`
          }
          return `${label}: updated`
        }
        return `${label}: ${summarizeValue(v)}`
      })
      .join(' · ')
  }
  return String(value)
}

function summarizeObjectWithDelta(
  value: Record<string, unknown>,
  other: Record<string, unknown> | null | undefined,
): string {
  const entries = Object.entries(value)
  if (entries.length === 0) return 'None'
  return entries
    .map(([k, v]) => {
      const label = k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())
      if (other && typeof other === 'object') {
        const delta = arrayDelta(other[k], v)
        if (delta) return `${label}: ${delta}`
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        return `${label}: updated`
      }
      return `${label}: ${summarizeValue(v)}`
    })
    .join(' · ')
}

function CellValue({
  value,
  compareTo,
}: {
  value: unknown
  compareTo?: unknown
}) {
  if (value !== null && typeof value === 'object') {
    const delta = !Array.isArray(value)
      ? null
      : compareTo !== undefined
        ? arrayDelta(compareTo, value)
        : null
    const summary =
      !Array.isArray(value) &&
      compareTo !== null &&
      typeof compareTo === 'object' &&
      !Array.isArray(compareTo)
        ? summarizeObjectWithDelta(
            value as Record<string, unknown>,
            compareTo as Record<string, unknown>,
          )
        : delta
          ? `${summarizeValue(value)} (${delta})`
          : summarizeValue(value)
    return (
      <>
        <span>{summary}</span>
        <TechDetails label="Raw JSON diff">
          <pre>{JSON.stringify(value, null, 2)}</pre>
        </TechDetails>
      </>
    )
  }
  return <>{summarizeValue(value)}</>
}

function PlanItem({
  row,
  names,
}: {
  row: PlanDiffItem
  names: ReturnType<typeof buildNameLookup>
}) {
  const keys = [
    ...new Set([
      ...Object.keys(row.before ?? {}),
      ...Object.keys(row.after ?? {}),
    ]),
  ]
  const displayName = names.entityName(row.kind, row.id)
  return (
    <details open={row.classification !== 'unchanged'}>
      <summary title={displayName !== row.id ? row.id : undefined}>
        <span className={'rg-tag ' + row.classification}>
          {title(row.classification)}
        </span>{' '}
        {title(row.kind)} · {displayName}
      </summary>
      <p>{names.humanize(row.summary)}</p>
      {!!keys.length && (
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => {
              const beforeVal = row.before?.[k]
              const afterVal = row.after?.[k]
              return (
                <tr key={k}>
                  <th scope="row">
                    {k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())}
                  </th>
                  <td>
                    <CellValue value={beforeVal} />
                  </td>
                  <td>
                    <CellValue value={afterVal} compareTo={beforeVal} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </details>
  )
}

export function Comparison({
  draft,
  plan,
  busy,
  dryRun,
  apply,
}: {
  draft?: RegistryPlanRequest
  plan: RegistryPlanDiff | null
  busy: boolean
  dryRun: () => void
  apply: () => void
}) {
  const allowed = applyEnabled(plan)
  const names = buildNameLookup(draft)
  const changedItems =
    plan?.items.filter((item) => item.classification !== 'unchanged') ?? []
  const unchangedItems =
    plan?.items.filter((item) => item.classification === 'unchanged') ?? []
  return (
    <section className="rg-box rg-plan">
      <div className="rg-heading">
        <h2>
          <GitCompareArrows />
          Dry run{' '}
          <HelpTip
            label="Registry dry run"
            content="Run plan validates isolation, grants, and limits and shows a field-level diff without modifying live state. Apply commits a new Registry revision; active runs keep their pinned revision."
          />
        </h2>
        <div className="row">
          <button disabled={busy} onClick={dryRun} className="btn">
            Run plan
          </button>
          <button
            disabled={busy || !allowed}
            className="btn primary"
            onClick={apply}
          >
            Apply
          </button>
        </div>
      </div>
      {!plan ? (
        <p>Run a plan to compare changes before applying.</p>
      ) : (
        <>
          <div className="rg-line">
            <b
              className={
                'rg-tag ' + (!plan.hasChanges ? '' : allowed ? 'ok' : 'bad')
              }
            >
              {!plan.hasChanges
                ? 'No-op: revision unchanged'
                : allowed
                  ? 'Ready to apply'
                  : 'Apply blocked'}
            </b>
            <small>
              Revision {plan.baseRevision} → {plan.targetRevision}
            </small>
          </div>
          {plan.violations.map((v, i) => {
            const target = v.bindingId
              ? names.bindingName(v.bindingId)
              : v.projectId
                ? names.projectName(v.projectId)
                : 'Registry'
            return (
              <div className="rg-violation" key={i}>
                <b>{title(v.code)}</b> · {target}
                <p>{names.humanize(v.message)}</p>
              </div>
            )
          })}
          {changedItems.map((row, i) => (
            <PlanItem key={row.id + i} row={row} names={names} />
          ))}
          {unchangedItems.length > 0 && (
            <details>
              <summary>Unchanged items ({unchangedItems.length})</summary>
              {unchangedItems.map((row, i) => (
                <PlanItem key={row.id + i} row={row} names={names} />
              ))}
            </details>
          )}
        </>
      )}
    </section>
  )
}
export function Policies({
  draft,
  previews,
}: {
  draft: RegistryPlanRequest
  previews: EffectivePolicyPreview[]
}) {
  const [selected, choose] = useState('')
  const candidates = draft.profiles.filter((p) =>
    previews.some((v) => v.profileId === p.id),
  )
  const id = candidates.find((p) => p.id === selected)?.id ?? candidates[0]?.id
  const visible = previews.filter((v) => v.profileId === id)
  return (
    <section className="rg-box rg-policies">
      <div className="rg-heading">
        <h2>
          <Layers3 />
          Effective policy preview{' '}
          <HelpTip
            label="Effective policy preview"
            content="Shows the combined limits, allowed actions, and required evidence for each binding after merging project grants with binding restrictions."
          />
        </h2>
        {!!id && (
          <select
            aria-label="Preview profile"
            value={id}
            onChange={(e) => choose(e.target.value)}
          >
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {!visible.length && (
        <p>No policy preview available. Run a plan after editing.</p>
      )}
      <div className="rg-grid">
        {visible.map((v) => {
          const b = draft.bindings.find((x) => x.bindingId === v.bindingId)
          const project = draft.projects.find((x) => x.id === v.projectId)
          const profile = draft.profiles.find((x) => x.id === v.profileId)
          const pinned = v.pinnedVersions,
            limits = v.effectiveLimits
          return (
            <article key={v.bindingId} title={v.bindingId}>
              <h3>
                {project?.name ?? v.projectId}{' '}
                <span className="rg-tag">
                  {b ? title(b.flavour.label) : v.bindingId}
                </span>
              </h3>
              <small>{profile?.name ?? v.profileId}</small>
              <dl>
                <dt>Role</dt>
                <dd>
                  {b && title(b.role)} · Profile r{pinned.profileRevision}
                </dd>
                <dt>Personality</dt>
                <dd>v{pinned.personalityVersion}</dd>
                <dt>Preset</dt>
                <dd>{title(pinned.preset)}</dd>
                <dt>Flavour</dt>
                <dd>v{pinned.flavourVersion}</dd>
              </dl>
              <h4>Required evidence</h4>
              <div className="rg-evidence">
                {v.requiredEvidence.map((e) => (
                  <span
                    key={e}
                    className={
                      'rg-tag ' +
                      (b?.flavour.additionalEvidence.includes(e) ? 'extra' : '')
                    }
                  >
                    {e.replaceAll('_', ' ')}
                  </span>
                ))}
                {!v.requiredEvidence.length && 'None'}
              </div>
              <h4>Effective limits</h4>
              <div className="rg-limits">
                <b>{limits.maxSpendUsd ? '$'+limits.maxSpendUsd : 'No spend cap'}</b> ·{' '}
                {limits.maxTokens ? limits.maxTokens.toLocaleString('en-US')+' tokens' : 'No token cap'} ·{' '}
                {limits.maxConcurrentRuns} concurrent
              </div>
              <h4>Allowed actions</h4>
              <p>{v.effectiveActions.join(' · ') || 'None'}</p>
              <h4>Skill versions</h4>
              <p>
                {Object.entries(pinned.skillVersions)
                  .map(([s, n]) => s + ' v' + n)
                  .join(' · ') || 'None'}
              </p>
              <p className="rg-summary">{v.renderedSummary}</p>
            </article>
          )
        })}
      </div>
    </section>
  )
}
