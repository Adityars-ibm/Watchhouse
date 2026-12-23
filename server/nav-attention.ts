import type { DeliverySnapshot } from '../contracts/delivery-v1.ts'
import type { GovernanceSnapshot } from '../contracts/governance-v1.ts'
import type { OwnerInboxSnapshot } from '../contracts/inbox-v1.ts'
import type { ManagerView } from '../contracts/manager-v1.ts'
import type { MemorySnapshot } from '../contracts/memory-v1.ts'
import type { OfficeSnapshot } from '../contracts/office-v1.ts'
import type { RegistrySnapshot } from '../contracts/registry-v1.ts'
import type { ResearchSnapshot } from '../contracts/research-v1.ts'
import type { DesignRoomsSnapshot } from '../contracts/rooms-v1.ts'
import type { RunControlSnapshot } from '../contracts/run-control-v2.ts'

export type NavAttentionTab =
  | 'office'
  | 'registry'
  | 'runs'
  | 'memory'
  | 'inbox'
  | 'rooms'
  | 'delivery'
  | 'research'
  | 'governance'

export type NavAttentionCounts = Record<NavAttentionTab, number>

export type NavAttentionResponse = {
  counts: NavAttentionCounts
  inboxByProject: Record<string, number>
}

export type ComputeNavAttentionInput = {
  projectId?: string
  managerGoals?: Array<{ projectId: string; status: ManagerView['goal'] extends infer G ? G extends { status: infer S } ? S : string : string }>
  blockedAgentsCount?: number
  pendingApprovalsCount?: number
  registry?: Pick<RegistrySnapshot, 'bindings'> | null
  runs?: Pick<RunControlSnapshot, 'runs'> | null
  memory?: Pick<MemorySnapshot, 'driftConflicts' | 'records'> | null
  inbox?: Pick<OwnerInboxSnapshot, 'requests'> | null
  rooms?: Pick<DesignRoomsSnapshot, 'rooms'> | null
  delivery?: Pick<DeliverySnapshot, 'candidates' | 'traces'> | null
  research?: Pick<ResearchSnapshot, 'pitches'> | null
  governance?: Array<Pick<GovernanceSnapshot, 'controls' | 'verification'>> | null
  disputedEvaluationsCount?: number
}

const CLOSED_INBOX_STATUSES = new Set(['resolved', 'proceeded_reversible'])
const ATTENTION_RUN_STATES = new Set(['failed', 'blocked', 'stalled', 'reconciling'])

export function computeNavAttention(input: ComputeNavAttentionInput): NavAttentionResponse {
  const scope = input.projectId?.trim() || undefined
  const matches = (pid: string | null | undefined): boolean => !scope || pid === scope

  // Office: paused/failed manager goals + blocked agents/pending approvals
  let office = 0
  if (Array.isArray(input.managerGoals)) {
    for (const g of input.managerGoals) {
      if (matches(g.projectId) && (g.status === 'paused' || g.status === 'failed')) {
        office += 1
      }
    }
  }
  office += Math.max(0, input.blockedAgentsCount ?? 0)
  office += Math.max(0, input.pendingApprovalsCount ?? 0)

  // Registry: bindings blocked on isolation or in shadow review mode
  let registry = 0
  if (input.registry?.bindings) {
    for (const b of input.registry.bindings) {
      if (!matches(b.projectId) || b.status === 'retired') continue
      if (b.status === 'blocked_isolation' || b.reviewMode === 'shadow') {
        registry += 1
      }
    }
  }

  // Runs: failed, blocked, stalled, reconciling, or requiring reconciliation
  let runs = 0
  if (input.runs?.runs) {
    for (const r of input.runs.runs) {
      if (!matches(r.projectId)) continue
      if (ATTENTION_RUN_STATES.has(r.state) || r.requiresReconciliation) {
        runs += 1
      }
    }
  }

  // Memory: unresolved drift conflicts + untrusted non-private evidence needing review
  let memory = 0
  if (input.memory) {
    for (const d of input.memory.driftConflicts ?? []) {
      if (matches(d.projectId) && d.status === 'unresolved') {
        memory += 1
      }
    }
    for (const rec of input.memory.records ?? []) {
      if (
        matches(rec.projectId) &&
        rec.trustStatus === 'untrusted_evidence' &&
        rec.layer !== 'private_note'
      ) {
        memory += 1
      }
    }
  }

  // Needs You (Inbox): non-closed requests + per-project map across all projects
  let inbox = 0
  const inboxByProject: Record<string, number> = {}
  if (input.inbox?.requests) {
    for (const req of input.inbox.requests) {
      if (!req || typeof req.status !== 'string' || CLOSED_INBOX_STATUSES.has(req.status)) {
        continue
      }
      if (typeof req.projectId === 'string' && req.projectId.trim()) {
        const pid = req.projectId.trim()
        inboxByProject[pid] = (inboxByProject[pid] ?? 0) + 1
      }
      if (matches(req.projectId)) {
        inbox += 1
      }
    }
  }

  // Rooms: undecided rooms, re-demos, spec amendments, or paused implementation
  let rooms = 0
  if (input.rooms?.rooms) {
    for (const room of input.rooms.rooms) {
      if (!matches(room.projectId)) continue
      if (
        !room.decision ||
        room.requiresReDemo ||
        room.specAmendmentRequested ||
        room.implementationPausedForSpec
      ) {
        rooms += 1
      }
    }
  }

  // Delivery: open PR candidates + traces ready to archive
  let delivery = 0
  if (input.delivery) {
    for (const cand of input.delivery.candidates ?? []) {
      if (!matches(cand.projectId)) continue
      if (cand.mergeQueueStatus !== 'merged' && cand.mergeQueueStatus !== 'rejected') {
        delivery += 1
      }
    }
    for (const trace of input.delivery.traces ?? []) {
      if (!matches(trace.projectId)) continue
      if (
        trace.specApproved &&
        trace.implementationPrsMerged >= trace.implementationPrsTotal &&
        !trace.archivedOnce &&
        trace.stage !== 'rolled_back'
      ) {
        delivery += 1
      }
    }
  }

  // Research: shortlisted or reconsideration pitches
  let research = 0
  if (input.research?.pitches) {
    for (const pitch of input.research.pitches) {
      if (!matches(pitch.projectId)) continue
      if (pitch.status === 'shortlisted' || pitch.status === 'reconsideration') {
        research += 1
      }
    }
  }

  // Governance: pending/failed controls, broken chain verifications, disputed evaluations
  let governance = 0
  if (Array.isArray(input.governance)) {
    for (const gov of input.governance) {
      for (const ctrl of gov.controls ?? []) {
        if (ctrl.status === 'pending' || ctrl.verificationStatus === 'failed') {
          governance += 1
        }
      }
      if (gov.verification && !gov.verification.valid) {
        governance += 1
      }
    }
  }
  governance += Math.max(0, input.disputedEvaluationsCount ?? 0)

  return {
    counts: {
      office,
      registry,
      runs,
      memory,
      inbox,
      rooms,
      delivery,
      research,
      governance,
    },
    inboxByProject,
  }
}

export type NavAttentionDeps = {
  poller?: {
    getSnapshotForOwner: (ownerId: string) => OfficeSnapshot
  }
  manager?: {
    command: (ownerId: string, body: Record<string, unknown>) => ManagerView
  }
  registry?: {
    getSnapshot: () => RegistrySnapshot
  }
  runSupervisor?: {
    getSnapshot: (ownerId?: string) => RunControlSnapshot
  }
  memoryService?: {
    getSnapshot: (params?: { projectId?: string | null; ownerId?: string }) => MemorySnapshot
  }
  inboxService?: {
    getSnapshot: (ownerId?: string) => OwnerInboxSnapshot
  }
  rooms?: {
    getSnapshot: (params?: { projectId?: string | null; ownerId?: string }) => DesignRoomsSnapshot
  }
  delivery?: {
    getSnapshot: (params?: { projectId?: string | null; ownerId?: string }) => DeliverySnapshot
  }
  research?: {
    getSnapshot: (params?: { projectId?: string | null; ownerId?: string }) => ResearchSnapshot
  }
  governanceService?: {
    getSnapshot: (projectId: string) => GovernanceSnapshot
  }
  evaluationsService?: {
    listEvaluations: (
      projectId: string,
      actor: { actorId: string; actorKind: 'owner' },
    ) => Array<{ status?: string }>
  }
}

function safeCall<T>(fn: () => T): T | null {
  try {
    return fn()
  } catch {
    return null
  }
}

export function collectNavAttention(
  deps: NavAttentionDeps,
  ownerId: string,
  projectId?: string,
): NavAttentionResponse {
  const scope = projectId?.trim() || undefined
  const registrySnap = deps.registry ? safeCall(() => deps.registry!.getSnapshot()) : null
  const runsSnap = deps.runSupervisor ? safeCall(() => deps.runSupervisor!.getSnapshot(ownerId)) : null
  const memorySnap = deps.memoryService ? safeCall(() => deps.memoryService!.getSnapshot({ ownerId })) : null
  const inboxSnap = deps.inboxService ? safeCall(() => deps.inboxService!.getSnapshot(ownerId)) : null
  const roomsSnap = deps.rooms ? safeCall(() => deps.rooms!.getSnapshot({ ownerId })) : null
  const deliverySnap = deps.delivery ? safeCall(() => deps.delivery!.getSnapshot({ ownerId })) : null
  const researchSnap = deps.research ? safeCall(() => deps.research!.getSnapshot({ ownerId })) : null

  const allProjectIds = new Set<string>()
  if (registrySnap) {
    for (const p of registrySnap.projects) allProjectIds.add(p.id)
  }
  if (scope) allProjectIds.add(scope)
  const targetProjectIds = scope ? [scope] : [...allProjectIds]

  const managerGoals: Array<{ projectId: string; status: string }> = []
  if (deps.manager) {
    for (const pid of targetProjectIds) {
      const view = safeCall(() => deps.manager!.command(ownerId, { action: 'status', projectId: pid }))
      if (view?.goal?.status) {
        managerGoals.push({ projectId: pid, status: view.goal.status })
      }
    }
  }

  let blockedAgentsCount = 0
  let pendingApprovalsCount = 0
  const pollerSnap = deps.poller ? safeCall(() => deps.poller!.getSnapshotForOwner(ownerId)) : null
  if (pollerSnap) {
    for (const proj of pollerSnap.projects ?? []) {
      if (scope && proj.id !== scope) continue
      if (proj.status === 'unavailable') {
        blockedAgentsCount += 1
        continue
      }
      for (const agent of proj.agents ?? []) {
        if (agent.runs.some((r) => r.state === 'blocked')) blockedAgentsCount += 1
      }
    }
  }

  const governanceSnapshots: Array<Pick<GovernanceSnapshot, 'controls' | 'verification'>> = []
  if (deps.governanceService) {
    for (const pid of targetProjectIds) {
      const snap = safeCall(() => deps.governanceService!.getSnapshot(pid))
      if (snap) governanceSnapshots.push(snap)
    }
  }

  let disputedEvaluationsCount = 0
  if (deps.evaluationsService) {
    const actor = { actorId: ownerId, actorKind: 'owner' as const }
    for (const pid of targetProjectIds) {
      const list = safeCall(() => deps.evaluationsService!.listEvaluations(pid, actor))
      if (Array.isArray(list)) {
        for (const ev of list) {
          if (ev.status === 'disputed') disputedEvaluationsCount += 1
        }
      }
    }
  }

  return computeNavAttention({
    projectId: scope,
    managerGoals,
    blockedAgentsCount,
    pendingApprovalsCount,
    registry: registrySnap,
    runs: runsSnap,
    memory: memorySnap,
    inbox: inboxSnap,
    rooms: roomsSnap,
    delivery: deliverySnap,
    research: researchSnap,
    governance: governanceSnapshots,
    disputedEvaluationsCount,
  })
}
