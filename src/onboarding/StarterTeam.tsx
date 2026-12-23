import { useState } from 'react'
import { HelpTip } from '../ui/HelpTip.tsx'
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
        Bulk remote agent mapping is only used in Observe mode (L0). Use the
        sections below to add existing profiles or create new agents at L
        {project.autonomyLevel}.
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
          : 'Connect the remote server (DAM), switch to Bob Shell, or assign profiles individually below.'}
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
        <div className="intake-note">
          Choose separate agents for planning. Add builders and reviewers for
          later steps. This stages Develop permissions for planning,
          implementation, review, and draft GitHub publication with two
          concurrent runs. Non-fast-path PRs require 2 independent approvals
          before merge.{' '}
          <HelpTip
            label="Shadow vs Active reviewer mode"
            content="New reviewers start in Shadow mode (advisory only, no vote). Promote a reviewer to Active in Registry after reviewing evaluation evidence (missed defects and false positives)."
          />
        </div>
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
            <span>
              Project spend cap (USD, optional){' '}
              <HelpTip
                label="Spend cap"
                content="0 or blank means uncapped. Set a finite dollar amount to stop new dispatches once project spend reaches the cap."
              />
            </span>
            <input
              type="number"
              step="0.01"
              min="0.02"
              name="usd"
              placeholder="No cap"
            />
          </label>
          <label>
            <span>
              Project token cap (optional){' '}
              <HelpTip
                label="Token cap"
                content="0 or blank means uncapped. Set a finite token count to stop new dispatches once token usage reaches the cap."
              />
            </span>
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
            <div className="intake-note">
              <span className="rg-tag">Optional / Local runtime</span> Using
              local Bob Shell runtime on this machine. Remote container
              isolation attestation and remote credential references are not
              required.{' '}
              <HelpTip
                label="Isolation evidence"
                content="Remote Distributed Agent Mesh (DAM) agents must attest separate containers and project-isolated credentials. Local Bob Shell agents run directly on this machine, so isolation proof is optional."
              />
            </div>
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
              <span>
                Isolation evidence reference{' '}
                <HelpTip
                  label="Isolation evidence"
                  content="Enter a reference (ticket ID, audit note, or boundary name — never a secret) confirming separate containers and project-isolated credentials for each bound agent."
                />
              </span>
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
                verified separate remote (DAM) containers and project-isolated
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
