import type {
  AgentView,
  OfficeSnapshot,
  ProjectView,
  RunView,
} from '../../contracts/office-v1.ts'
import type { BindingEntry } from './bindings-loader.ts'
import {
  DamAdapterError,
  type RawDamAgent,
  type RawDamApproval,
  type RawDamSession,
} from './cli-adapter.ts'

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeUtcIso(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!ISO_UTC_RE.test(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

/**
 * Maps pending HITL approvals to a fixed, sanitized blocker label. Never
 * forwards raw paths, URLs, prompts, or provider error strings.
 */
export function sanitizeApprovalBlocker(approval: RawDamApproval): string {
  const hint = [approval.kind, approval.type, approval.category]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase()

  if (hint.includes('egress') || hint.includes('network') || hint.includes('http')) {
    return 'Pending egress approval'
  }
  if (
    hint.includes('authz') ||
    hint.includes('auth') ||
    hint.includes('external') ||
    hint.includes('oauth')
  ) {
    return 'Pending external authz approval'
  }
  if (hint.includes('tool') || hint.includes('exec') || hint.includes('command')) {
    return 'Pending tool approval'
  }
  return 'Pending human approval'
}

export function makeForbiddenProject(id: string, name: string): ProjectView {
  return {
    id,
    name,
    observedAt: null,
    status: 'forbidden',
    agents: [],
  }
}

function runStateRank(state: RunView['state']): number {
  switch (state) {
    case 'blocked':
      return 3
    case 'running':
      return 2
    case 'waiting':
      return 1
    case 'unknown':
      return 0
  }
}

function validateRawAgent(raw: unknown): RawDamAgent {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.length === 0) {
    throw new DamAdapterError('malformed', 'Malformed DAM agent record')
  }
  if (typeof raw.name !== 'string') {
    throw new DamAdapterError('malformed', 'Malformed DAM agent name')
  }
  return raw as RawDamAgent
}

function validateRawApproval(raw: unknown): RawDamApproval {
  if (!isRecord(raw)) {
    throw new DamAdapterError('malformed', 'Malformed DAM approval record')
  }
  return raw as RawDamApproval
}

function validateRawSession(raw: unknown): RawDamSession {
  if (!isRecord(raw) || typeof raw.sessionId !== 'string' || raw.sessionId.length === 0) {
    throw new DamAdapterError('malformed', 'Malformed DAM session record')
  }
  if (raw.running !== undefined && typeof raw.running !== 'boolean') {
    throw new DamAdapterError('malformed', 'Malformed DAM session running flag')
  }
  return raw as RawDamSession
}

function getApprovalAgentId(approval: RawDamApproval): string | null {
  if (typeof approval.agentId === 'string' && approval.agentId.length > 0) {
    return approval.agentId
  }
  if (typeof approval.agent === 'string' && approval.agent.length > 0) {
    return approval.agent
  }
  return null
}

function isPendingApproval(approval: RawDamApproval): boolean {
  if (approval.status === undefined) return true
  return approval.status.toLowerCase() === 'pending'
}

export type MapProjectOptions = {
  projectId: string
  projectName: string
  bindings: BindingEntry[]
  agents: RawDamAgent[]
  approvals: RawDamApproval[]
  sessionsByAgentId: Map<string, RawDamSession[]>
  observedAt: string
}

/**
 * Pure sanitizing mapper converting validated DAM CLI payloads into a
 * `ProjectView` conforming strictly to `contracts/office-v1.ts`.
 *
 * Privacy invariants:
 * - Unbound DAM agents are dropped completely.
 * - `session.title` is NEVER forwarded (`RunView.task` is always `null`).
 * - `lastToolSummary` is always `null` in v1 (never calls `session show`).
 * - `room` comes only from `binding.defaultRoom ?? null`.
 * - Runs are deduplicated by `${bindingId}:${runId}`.
 */
export function mapProjectObservations(options: MapProjectOptions): ProjectView {
  const {
    projectId,
    projectName,
    bindings,
    agents,
    approvals,
    sessionsByAgentId,
    observedAt,
  } = options

  const safeObservedAt = normalizeUtcIso(observedAt)
  if (!safeObservedAt) {
    throw new DamAdapterError('malformed', 'observedAt must be a UTC ISO-8601 timestamp')
  }

  const agentsById = new Map<string, RawDamAgent>()
  for (const raw of agents) {
    const validated = validateRawAgent(raw)
    agentsById.set(validated.id, validated)
  }

  const pendingApprovalsByAgent = new Map<string, RawDamApproval[]>()
  for (const raw of approvals) {
    const validated = validateRawApproval(raw)
    if (!isPendingApproval(validated)) continue
    const targetId = getApprovalAgentId(validated)
    if (!targetId) continue
    const list = pendingApprovalsByAgent.get(targetId) ?? []
    list.push(validated)
    pendingApprovalsByAgent.set(targetId, list)
  }

  const mappedAgents: AgentView[] = []

  for (const binding of bindings) {
    if (binding.projectId !== projectId) continue

    const damAgent = agentsById.get(binding.damAgentId ?? binding.bindingId)
    if (!damAgent) {
      // Bound agent not present in authorized provider inventory: omit cleanly.
      continue
    }

    const room = binding.defaultRoom ?? null
    const agentApprovals =
      pendingApprovalsByAgent.get(binding.damAgentId ?? binding.bindingId) ?? []
    const agentBlocker =
      damAgent.disabled === true
        ? 'Agent disabled'
        : damAgent.overBudget === true
          ? 'Agent over budget'
          : agentApprovals.length > 0
            ? sanitizeApprovalBlocker(agentApprovals[0])
            : null

    const rawSessions = sessionsByAgentId.get(binding.damAgentId ?? binding.bindingId) ?? []
    const runsByKey = new Map<string, RunView>()

    for (const rawSession of rawSessions) {
      const session = validateRawSession(rawSession)
      const isRunning = session.running === true
      if (!isRunning) {
        continue
      }
      const key = `${binding.bindingId}:${session.sessionId}`
      const startedAt = normalizeUtcIso(session.runStartedAt)
      const candidate: RunView = agentBlocker
        ? {
            id: session.sessionId,
            task: null,
            state: 'blocked',
            room,
            startedAt,
            lastToolSummary: null,
            blocker: agentBlocker,
          }
        : {
            id: session.sessionId,
            task: null,
            state: 'running',
            room,
            startedAt,
            lastToolSummary: null,
            blocker: null,
          }

      const existing = runsByKey.get(key)
      if (!existing || runStateRank(candidate.state) > runStateRank(existing.state)) {
        runsByKey.set(key, candidate)
      }
    }

    // If blocked (pending approval, overBudget, or disabled) with no active
    // running session, synthesize a deterministic blocked run so the UI
    // surfaces the blocker clearly.
    if (agentBlocker && runsByKey.size === 0) {
      const syntheticRunId =
        damAgent.disabled === true
          ? 'status-disabled'
          : damAgent.overBudget === true
            ? 'status-over-budget'
            : agentApprovals[0]?.id
              ? `approval-${agentApprovals[0].id}`
              : 'approval-pending'
      const approvalStartedAt =
        agentApprovals.length > 0
          ? normalizeUtcIso(agentApprovals[0].createdAt)
          : null
      runsByKey.set(`${binding.bindingId}:${syntheticRunId}`, {
        id: syntheticRunId,
        task: null,
        state: 'blocked',
        room,
        startedAt: approvalStartedAt,
        lastToolSummary: null,
        blocker: agentBlocker,
      })
    }

    mappedAgents.push({
      profileId: binding.profileId,
      bindingId: binding.bindingId,
      name: binding.displayName,
      role: binding.role,
      runs: Array.from(runsByKey.values()),
    })
  }

  return {
    id: projectId,
    name: projectName,
    observedAt: safeObservedAt,
    status: 'ok',
    agents: mappedAgents,
  }
}

/**
 * Runtime assertion verifying all `contracts/office-v1.ts` discriminated union
 * invariants before serving a snapshot over HTTP.
 */
export function assertValidOfficeSnapshot(snapshot: OfficeSnapshot): OfficeSnapshot {
  if (snapshot.schemaVersion !== 1) {
    throw new DamAdapterError('malformed', 'Unsupported snapshot schemaVersion')
  }
  if (snapshot.source !== 'dam' && snapshot.source !== 'fixture') {
    throw new DamAdapterError('malformed', 'Invalid snapshot source')
  }
  if (!normalizeUtcIso(snapshot.snapshotAt)) {
    throw new DamAdapterError('malformed', 'Invalid snapshotAt timestamp')
  }
  for (const project of snapshot.projects) {
    if (project.status === 'forbidden') {
      if (project.observedAt !== null || project.agents.length !== 0) {
        throw new DamAdapterError(
          'malformed',
          'Forbidden project must have null observedAt and empty agents',
        )
      }
      continue
    }
    if (project.observedAt !== null && !normalizeUtcIso(project.observedAt)) {
      throw new DamAdapterError('malformed', 'Invalid project observedAt timestamp')
    }
    for (const agent of project.agents) {
      for (const run of agent.runs) {
        if (run.state === 'blocked') {
          if (typeof run.blocker !== 'string' || run.blocker.trim().length === 0) {
            throw new DamAdapterError(
              'malformed',
              'Blocked run must include a non-empty blocker string',
            )
          }
        } else if (run.blocker !== null) {
          throw new DamAdapterError(
            'malformed',
            'Non-blocked run must have null blocker',
          )
        }
      }
    }
  }
  return snapshot
}
