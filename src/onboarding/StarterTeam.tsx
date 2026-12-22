import { useState } from 'react'
import type { RuntimeState } from '../../contracts/onboarding-v1.ts'
import type {
  RegistryRole,
  RegistryPlanRequest,
  DiscoveredDamAgent,
  ProjectConfig,
} from '../../contracts/registry-v1.ts'
import './workflow.css'

const roles: RegistryRole[] = [
  'manager',
  'research',
  'backend',
  'ui',
  'architect',
  'qa',
  'security',
]
export function StarterTeam({
  project,
  agents,
  draft,
  runtime,
  stage,
}: {
  project: ProjectConfig
  agents: DiscoveredDamAgent[]
  draft: RegistryPlanRequest
  runtime?: RuntimeState
  stage: (next: RegistryPlanRequest) => void
}) {
  const [error, setError] = useState('')
  const isBob = runtime?.provider === 'bob'
  const isUnavailable = (a: DiscoveredDamAgent) => {
    const state = a.state?.toLowerCase()
    return state === 'hibernated' || state === 'stopped'
  }
  const stateRank = (a: DiscoveredDamAgent) => {
    const state = a.state?.toLowerCase()
    if (state === 'running') return 0
    if (isUnavailable(a)) return 2
    return 1
  }
  const available = agents
    .filter(
      (a) =>
        !a.disabled &&
        !a.overBudget &&
        !a.alreadyBoundToProjectId &&
        !draft.bindings.some(
          (b) => b.status !== 'retired' && b.damAgentId === a.damAgentId,
        ),
    )
    .sort((a, b) => stateRank(a) - stateRank(b))
  if (project.autonomyLevel !== 0) {
    return (
      <p className="intake-note">
        Quick team setup is only available while the project is in Observe mode
        (autonomy level 0). Use the controls below to add or edit team members.
      </p>
    )
  }
  if (available.length < 2) {
    return (
      <p className="intake-note">
        Quick team setup needs at least 2 available unassigned agents (currently{' '}
        {available.length} available).{' '}
        {isBob
          ? 'Verify your local Bob Shell agents or assign profiles individually below.'
          : 'Connect DAM, switch to Bob Shell, or assign profiles individually below.'}
      </p>
    )
  }
  return (
    <details className="workflow">
      <summary>Set up a team from discovered agents</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const profiles = [...draft.profiles],
            bindings = [...draft.bindings]
          const seen = new Set<string>()
          for (const role of roles) {
            const agent = available.find((a) => a.damAgentId === f.get(role))
            if (!agent || isUnavailable(agent)) continue
            const id = agent.damAgentId
            if (seen.has(id)) {
              setError('Choose a different agent for each role.')
              return
            }
            seen.add(id)
            const profileId = 'profile-' + crypto.randomUUID()
            profiles.push({
              id: profileId,
              name: agent.displayLabel,
              revision: 0,
              defaultRole: role,
              preset: 'balanced',
              skills: [],
              maxConcurrentRuns: 1,
              reservedReviewPercent: 0,
              personality: {
                version: '1',
                voice: 'Concise',
                values: ['Evidence'],
                workingStyle: 'Small reversible changes',
                reviewLens: 'Verify acceptance criteria',
                escalationCues: ['Scope change'],
              },
            })
            bindings.push({
              bindingId: 'binding-' + crypto.randomUUID(),
              profileId,
              projectId: project.id,
              damAgentId: id,
              role,
              flavour: {
                id: role,
                version: '1',
                label: role,
                instructionsSummary: 'Stay within the approved scope.',
                additionalEvidence: [],
              },
              reviewMode: 'shadow',
              status: 'active',
              pinnedRevision: draft.expectedRevision,
              retiredAt: null,
              retirementReason: null,
              isolation: {
                boundaryId: id,
                workspaceType: isBob ? 'sandbox' : 'container',
                credentialBoundary: 'isolated',
                verified: true,
                proof:
                  (String(f.get('proof') ?? '').trim() ||
                    (isBob ? 'Bob Shell local runtime' : '')) +
                  ' · ' +
                  id,
              },
            })
          }
          stage({
            ...draft,
            profiles,
            bindings,
            projects: draft.projects.map((p) =>
              p.id === project.id
                ? {
                    ...p,
                    autonomyLevel: 2,
                    limits: {
                      ...p.limits,
                      maxConcurrentRuns: 2,
                      maxSpendUsd: Number(f.get('usd')),
                      maxTokens: Number(f.get('tokens')),
                      allowedActions: [
                        'observe',
                        'plan',
                        'implement',
                        'review',
                        'publish',
                      ],
                    },
                  }
                : p,
            ),
          })
        }}
      >
        <p>
          Choose separate agents for planning. Add builders and reviewers for
          later steps. This stages Develop permissions for planning,
          implementation, review, and draft GitHub publication with two
          concurrent runs.
        </p>
        {roles.map((role, i) => (
          <label key={role}>
            {
              [
                'Manager',
                'Researcher',
                'Backend',
                'UI',
                'Architect',
                'QA',
                'Security',
              ][i]
            }
            <select name={role} required={i < 2}>
              <option value="">{i < 2 ? 'Choose agent' : 'Optional'}</option>
              {available.map((a) => (
                <option
                  key={a.damAgentId}
                  value={a.damAgentId}
                  disabled={isUnavailable(a)}
                >
                  {a.displayLabel} · {a.damAgentId}
                  {a.state ? ` (${a.state})` : ''}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div className="work-row">
          <label>
            Project spend cap (USD, optional)
            <input
              type="number"
              step="0.01"
              min="0.02"
              name="usd"
              placeholder="No cap"
            />
          </label>
          <label>
            Project token cap (optional)
            <input
              type="number"
              min="2"
              name="tokens"
              placeholder="No cap"
            />
          </label>
        </div>
        {isBob ? (
          <>
            <p className="intake-note">
              Using local Bob Shell runtime on this machine. DAM container
              isolation attestation is not required.
            </p>
            <label>
              Local runtime note (optional)
              <input
                name="proof"
                maxLength={140}
                placeholder="Optional note, no credentials"
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Isolation evidence reference
              <input
                required
                name="proof"
                pattern=".*\S.*"
                maxLength={140}
                placeholder="Reference only, no credentials"
              />
            </label>
            <label>
              <span>
                <input type="checkbox" required style={{ width: 'auto' }} /> I
                verified separate DAM containers and project-isolated
                credentials for these agents.
              </span>
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="btn">Stage team</button>
      </form>
    </details>
  )
}
