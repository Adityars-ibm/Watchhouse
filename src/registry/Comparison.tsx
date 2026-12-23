import { useState } from 'react'
import { GitCompareArrows, Layers3 } from 'lucide-react'
import type {
  EffectivePolicyPreview,
  RegistryPlanRequest,
  RegistryPlanDiff,
} from '../../contracts/registry-v1.ts'
import { applyEnabled } from './validation.ts'
import { title } from './Editors.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'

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
          return `${label}: ${Array.isArray(v) ? v.length + ' items' : 'updated'}`
        }
        return `${label}: ${summarizeValue(v)}`
      })
      .join(' · ')
  }
  return String(value)
}

function CellValue({ value }: { value: unknown }) {
  if (value !== null && typeof value === 'object') {
    return (
      <>
        <span>{summarizeValue(value)}</span>
        <TechDetails label="Raw JSON diff">
          <pre>{JSON.stringify(value, null, 2)}</pre>
        </TechDetails>
      </>
    )
  }
  return <>{summarizeValue(value)}</>
}
export function Comparison({
  plan,
  busy,
  dryRun,
  apply,
}: {
  plan: RegistryPlanDiff | null
  busy: boolean
  dryRun: () => void
  apply: () => void
}) {
  const allowed = applyEnabled(plan)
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
          {plan.violations.map((v, i) => (
            <div className="rg-violation" key={i}>
              <b>{title(v.code)}</b> · {v.bindingId ?? v.projectId}
              <p>{v.message}</p>
            </div>
          ))}
          {plan.items.map((row, i) => {
            const keys = [
              ...new Set([
                ...Object.keys(row.before ?? {}),
                ...Object.keys(row.after ?? {}),
              ]),
            ]
            return (
              <details
                key={row.id + i}
                open={row.classification !== 'unchanged'}
              >
                <summary>
                  <span className={'rg-tag ' + row.classification}>
                    {title(row.classification)}
                  </span>{' '}
                  {row.kind} · {row.id}
                </summary>
                <p>{row.summary}</p>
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
                      {keys.map((k) => (
                        <tr key={k}>
                          <th scope="row">
                            {k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())}
                          </th>
                          <td><CellValue value={row.before?.[k]} /></td>
                          <td><CellValue value={row.after?.[k]} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </details>
            )
          })}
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
          const pinned = v.pinnedVersions,
            limits = v.effectiveLimits
          return (
            <article key={v.bindingId}>
              <h3>
                {project?.name ?? v.projectId}{' '}
                <span className="rg-tag">
                  {b?.flavour.label ?? v.bindingId}
                </span>
              </h3>
              <small>{v.bindingId}</small>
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
