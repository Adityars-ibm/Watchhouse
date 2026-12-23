import type {
  ControlRoomId,
  ControlRunState,
} from '../../contracts/run-control-v2.ts'

export type ProviderUsageSnapshot = {
  costMicros: number
  tokensUsed: number
  zeroCostModel: boolean
}

export type PlanningContext = {
  roomId: string
  role: string
  goal: string
  evidence: string[]
  replyAs?: string
  managerId?: string
  stage?:
    | 'manage'
    | 'research'
    | 'implement'
    | 'spec'
    | 'prototype'
    | 'review'
    | 'issue_revision'
    | 'pr_review'
  prReview?: {
    prId: string
    changeId: string
    kind: string
    headSha: string
    baseSha: string
    specDigest: string
    policyVersion: string
    title: string
    reviewerId: string
    reviewRole: string
  }
}
export type ProviderMemoryContext = {
  projectMemory: string[]
  agentPrivateNotes: string[]
}

export type ResolvedSkill = {
  id: string
  version: string
  title: string
  instructions: string
}

export type ProviderAgentContext = {
  profileName: string
  role: string
  preset: string
  personality: {
    version: string
    voice: string
    values: string[]
    workingStyle: string
    reviewLens: string
    escalationCues: string[]
  }
  flavour: {
    name: string
    version: string
    instructionsSummary: string
    additionalEvidence: string[]
  }
  skills: ResolvedSkill[]
}

export type ProviderSubmitInput = {
  maxCostUsd?: number
  planning?: PlanningContext
  memoryContext?: ProviderMemoryContext
  agentContext?: ProviderAgentContext
  runId: string
  assignmentId: string
  projectId: string
  bindingId: string
  damAgentId: string
  taskLabel: string
  room: ControlRoomId | null
  pinnedRevision: number
  leaseFencingToken: number
  idempotencyKey: string
}

export type ProviderSubmitResult = {
  accepted: boolean
  damSessionId: string
  usage?: ProviderUsageSnapshot
  summary?: string
}

export type ProviderCancelInput = {
  runId: string
  projectId: string
  bindingId: string
  damSessionId: string | null
  leaseFencingToken: number | null
  reason: string
}

export type ProviderCancelResult = {
  confirmed: boolean
  timedOut?: boolean
  terminalState?: 'cancelled' | 'completed' | 'failed'
  confirmedAt?: string
  summary?: string
}

export type ProviderReconcileInput = {
  runId: string
  assignmentId: string
  projectId: string
  bindingId: string
  damSessionId: string | null
}

export type ProviderReconcileResult = {
  finalText?: string
  found: boolean
  damSessionId: string | null
  state: ControlRunState
  usage?: ProviderUsageSnapshot
  summary?: string
}

export type ProviderUsageInput = {
  runId: string
  projectId: string
  bindingId: string
  damSessionId: string | null
}

export type ProviderUsageResult = ProviderUsageSnapshot

export type RunProviderAdapter = {
  submit(input: ProviderSubmitInput): Promise<ProviderSubmitResult>
  cancel(input: ProviderCancelInput): Promise<ProviderCancelResult>
  reconcile(input: ProviderReconcileInput): Promise<ProviderReconcileResult>
  getUsage(input: ProviderUsageInput): Promise<ProviderUsageResult>
}

/**
 * Default observer-only provider that refuses external execution.
 */
export function createDisabledRunProvider(): RunProviderAdapter {
  return {
    async submit(): Promise<ProviderSubmitResult> {
      throw new Error('Run control provider is disabled (observer-only mode)')
    },
    async cancel(): Promise<ProviderCancelResult> {
      return {
        confirmed: false,
        timedOut: true,
        summary:
          'Run control provider is disabled; cancellation cannot be confirmed.',
      }
    },
    async reconcile(): Promise<ProviderReconcileResult> {
      return {
        found: false,
        damSessionId: null,
        state: 'unknown',
        summary: 'Run control provider is disabled.',
      }
    },
    async getUsage(): Promise<ProviderUsageResult> {
      return {
        costMicros: 0,
        tokensUsed: 0,
        zeroCostModel: true,
      }
    },
  }
}
