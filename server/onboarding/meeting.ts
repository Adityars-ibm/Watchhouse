import type { ResearchPitch } from '../../contracts/research-v1.ts'
import type { Home, Review } from '../../contracts/onboarding-v1.ts'
import type {
  ProjectConfig,
  RegistrySnapshot,
} from '../../contracts/registry-v1.ts'
import type { RunSupervisor } from '../runs/supervisor.ts'
import type { RoomsService } from '../rooms/service.ts'
import { IntakeError } from './github.ts'

export type Planning = {
  supervisor: RunSupervisor
  rooms: RoomsService
  useReply?: (binding: string, project: string) => boolean
  enabled: boolean | (() => boolean)
  enforced: boolean | (() => boolean)
  participant: (
    binding: string,
    project: string,
    agent: string,
  ) => string | undefined
}
export function runtimeFlag(value: Planning['enabled']) {
  return typeof value === 'function' ? value() : value
}
export function readiness(
  config: Planning,
  owner: string,
  project: ProjectConfig,
  registry: RegistrySnapshot,
  roomId: string | null,
  runs = config.supervisor.getSnapshot(owner),
) {
  const { participant } = config
  const enabled = runtimeFlag(config.enabled)
  const enforced = runtimeFlag(config.enforced)
  const control = runs.projects.find((p) => p.projectId === project.id)
  const blockers: string[] = []
  const { allowedActions, maxConcurrentRuns, maxSpendUsd, maxTokens } =
    project.limits
  if (project.autonomyLevel < 1)
    blockers.push('Choose Suggest or higher in Registry.')
  if (!allowedActions.includes('plan'))
    blockers.push('Grant the plan action in project limits.')
  if (!enabled || !runs.capabilities.canDispatch)
    blockers.push('Enable the selected runtime for live runs.')
  if (!control || control.dispatchState !== 'active')
    blockers.push('Resume project dispatch.')
  if (
    !enforced ||
    !control ||
    control.budget.budgetExhausted ||
    (maxSpendUsd > 0 && !control.budget.zeroCostModel && maxSpendUsd <= control.budget.spendUsd) ||
    (maxTokens > 0 && maxTokens <= control.budget.tokensUsed)
  )
    blockers.push('Check budget enforcement or exhausted limits.')
  if (
    control &&
    control.activeCount + control.queuedCount + 2 > maxConcurrentRuns
  )
    blockers.push('Allow two available project run slots.')
  const team = registry.bindings.filter(
    (b) => b.projectId === project.id && b.status === 'active',
  )
  const selected = [
    team.find((b) => b.role === 'manager'),
    team.find((b) => b.role === 'research' || b.role === 'research_lead'),
  ]
  const members = selected.flatMap((b, index) => {
    if (!b) {
      blockers.push(index ? 'Assign a researcher.' : 'Assign a manager.')
      return []
    }
    const agent = registry.discoveredAgents.find(
      (a) => a.damAgentId === b.damAgentId,
    )
    const identity = participant(b.bindingId, project.id, b.damAgentId)
    const profile = runs.profiles.find((p) => p.profileId === b.profileId)
    if (
      !identity || /[\s/\\?#]/.test(identity) || identity === '.' || identity === '..' ||
      !agent ||
      agent.overBudget ||
      agent.disabled ||
      !b.isolation.verified ||
      !b.isolation.proof ||
      b.isolation.credentialBoundary !== 'isolated' ||
      b.isolation.workspaceType === 'shared_workspace' ||
      (b.flavour.restrictActionsTo &&
        !b.flavour.restrictActionsTo.includes('plan'))
    )
      blockers.push(
        'Check sandbox, participant identity, isolation and plan access for ' + b.role + '.',
      )
    if (
      !profile ||
      profile.exhausted ||
      profile.activeRuns + profile.queuedAssignments >=
        profile.maxConcurrentRuns
    )
      blockers.push('Free capacity for ' + b.role + '.')
    return [{ b, identity: identity ?? '', name: profile?.name ?? b.role }]
  })
  if (
    members.length === 2 &&
    (members[0].identity === members[1].identity ||
      members[0].b.profileId === members[1].b.profileId ||
      members[0].b.damAgentId === members[1].b.damAgentId)
  )
    blockers.push('Use two distinct planning participants.')
  const spend = Math.max(
    0,
    Math.floor((maxSpendUsd - (control?.budget.spendUsd ?? 0)) * 50) / 100,
  )
  const tokens = Math.max(
    0,
    Math.floor((maxTokens - (control?.budget.tokensUsed ?? 0)) / 2),
  )
  if (
    (maxSpendUsd > 0 && !spend) ||
    (maxTokens > 0 && !tokens) ||
    members.some(
      ({ b }) =>
        (b.flavour.maxSpendUsd ?? spend) < spend ||
        (b.flavour.maxTokens ?? tokens) < tokens,
    )
  )
    blockers.push('Check the per-agent limits for half the remaining budget.')
  const view: Home['meeting'] = {
    blockers,
    participants: members.map((m) => m.name + ' · ' + m.b.role),
    spend,
    tokens,
    roomId,
  }
  return { view, members }
}

export function startPlanning(
  config: Planning,
  owner: string,
  project: ProjectConfig,
  registry: RegistrySnapshot,
  goal: string,
  review: Review | null,
  key: string,
  pitch?: ResearchPitch,
  managerId?: string,
  meetingRuns?: string[],
  reservation?: {spend:number,tokens:number},
) {
  const { members, view } = readiness(config, owner, project, registry, null)
  if (view.blockers.length) throw new IntakeError(422, view.blockers.join(' '))
  const evidence = (review?.decisions ?? [])
    .filter((d) =>
      review?.report.findings.some(
        (f) => f.id === d.id && f.category === 'Assumption',
      ),
    )
    .map((d) => {
      const text =
        d.correction || review!.report.findings.find((f) => f.id === d.id)!.text
      return {
        kind: 'research' as const,
        label:
          (d.status === 'open' ? 'Open question · ' : 'Reviewed · ') + text,
        uri: null,
      }
    })
  if (review)
    evidence.unshift({
      kind: 'research',
      label:
        'Scanned revision · ' +
        review.report.repository.name +
        ' @ ' +
        review.report.revision,
      uri: null,
    })
  if (pitch) {
    for (const label of [
      ...pitch.corroboratingSources,
      ...pitch.assumptions,
      ...pitch.counterevidence,
      pitch.reversibleExperiment,
    ].slice(0, 12)) {
      evidence.push({ kind: 'research', label: label.slice(0, 240), uri: null })
    }
  }
  const { room } = config.rooms.createRoom(
    {
      projectId: project.id,
      workRef: pitch?.pitchId ?? managerId ?? 'intake-' + project.id,
      kind: 'planning',
      title: pitch?.title ?? 'First planning meeting',
      question: goal,
      presenterId: members[0].identity,
      challengerId: members[1].identity,
      requiredRoles: members.map((m) => m.b.role),
      presenterEvidence: evidence,
      deadlineAt: new Date(Date.now() + 86400000).toISOString(),
      outcomeRule: 'Review evidence before accepting, revising or deferring.',
      idempotencyKey: key,
    },
    owner,
  )
  for (const { b, identity } of members) {
    const receipt = config.supervisor.dispatch(
      {
        projectId: project.id,
        bindingId: b.bindingId,
        taskLabel:
          (pitch?.title ?? 'First planning meeting').slice(0, 120) +
          ' · ' +
          b.role,
        room: 'management',
        estimatedSpendUsd: reservation?.spend ?? view.spend,
        estimatedTokens: reservation?.tokens ?? view.tokens,
        idempotencyKey: key + '-' + b.bindingId,
      },
      owner,
      {
        ...(managerId ? {managerId} : {}),
        roomId: room.id,
        role: b.role,
        goal,
        ...(config.useReply?.(b.bindingId, project.id)
          ? { replyAs: identity }
          : {}),
        evidence: evidence.map((e) => e.label),
      },
    )
    if (receipt.runId) meetingRuns?.push(receipt.runId)
    if (!receipt.accepted)
      throw new IntakeError(422, 'Planning dispatch blocked.')
  }
  return room.id
}
