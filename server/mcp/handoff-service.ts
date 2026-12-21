import { randomUUID } from 'node:crypto'
import type {
  CommandReceipt,
  ControlRunState,
  McpHandoffPayload,
} from '../../contracts/run-control-v2.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import {
  RunControlConflictError,
  RunControlForbiddenError,
  RunControlNotFoundError,
  RunControlPolicyError,
  sanitizeSummary,
  validateMcpHandoffPayload,
} from '../runs/validation.ts'
import type { RunControlStore } from '../store/run-control-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'

export type McpHandoffServiceOptions = {
  registryStore: RegistryStore
  runStore: RunControlStore
  clock?: () => number
  enabled?: boolean | (() => boolean)
}

export type McpHandoffService = {
  submitHandoff(rawPayload: unknown, scopedBindingId?: string): CommandReceipt
}

const STATUS_TO_RUN_STATE: Record<McpHandoffPayload['status'], ControlRunState> = {
  progress: 'running',
  blocked: 'blocked',
  completed: 'completed',
  failed: 'failed',
}

/**
 * Structured agent-to-Watchhouse callback service over scoped per-agent MCP
 * connections. Strictly fences writes by active bindingId + leaseFencingToken
 * and deduplicates by idempotencyKey.
 */
export function createMcpHandoffService(options: McpHandoffServiceOptions): McpHandoffService {
  const { registryStore, runStore, clock = Date.now, enabled = true } = options
  const isEnabled = (): boolean => (typeof enabled === 'function' ? enabled() : enabled)

  function submitHandoff(rawPayload: unknown, scopedBindingId?: string): CommandReceipt {
    if (!isEnabled()) {
      throw new RunControlForbiddenError('MCP callback capability is disabled')
    }

    const payload = validateMcpHandoffPayload(rawPayload)
    if (scopedBindingId && scopedBindingId !== payload.bindingId) {
      throw new RunControlForbiddenError('Scoped MCP bindingId does not match payload bindingId')
    }

    const payloadHash = hashRequestPayload({
      runId: payload.runId,
      assignmentId: payload.assignmentId,
      bindingId: payload.bindingId,
      leaseFencingToken: payload.leaseFencingToken,
      status: payload.status,
      verifiedProgress: payload.verifiedProgress,
      artifacts: payload.artifacts,
      rejectedPaths: payload.rejectedPaths,
      openQuestions: payload.openQuestions,
      nextCheck: payload.nextCheck,
    })

    const existingHandoff = runStore.getMcpHandoff(payload.idempotencyKey)
    if (existingHandoff) {
      if (existingHandoff.payloadHash !== payloadHash) {
        throw new RunControlConflictError(
          'MCP handoff idempotency key already used with a different payload',
        )
      }
      const existingRun = runStore.getRun(existingHandoff.runId)
      const projectId = existingRun?.projectId ?? ''
      const projectState = projectId ? runStore.getProjectControlState(projectId) : null
      return {
        schemaVersion: 2,
        receiptId: `rcpt-mcp-${payload.idempotencyKey}`,
        idempotencyKey: payload.idempotencyKey,
        accepted: true,
        noOp: true,
        projectId,
        sequence: projectState?.sequence ?? 0,
        runId: existingHandoff.runId,
        state: existingRun?.state ?? STATUS_TO_RUN_STATE[payload.status],
        requiresReconciliation: existingRun?.requiresReconciliation ?? false,
        confirmedAt: existingHandoff.createdAt,
        summary: existingHandoff.summary,
      }
    }

    return runStore.transaction(() => {
      const run = runStore.getRun(payload.runId)
      if (!run) {
        throw new RunControlNotFoundError(`Run "${payload.runId}" not found`)
      }
      if (run.assignmentId !== payload.assignmentId || run.bindingId !== payload.bindingId) {
        throw new RunControlForbiddenError('MCP handoff binding or assignment does not match run')
      }

      const binding = registryStore.getBinding(payload.bindingId)
      if (!binding || binding.status !== 'active') {
        throw new RunControlPolicyError('MCP handoff binding is not active')
      }

      const projectState = runStore.getProjectControlState(run.projectId)
      if (projectState.dispatchState === 'frozen') {
        throw new RunControlPolicyError('Project is frozen; MCP handoff writes rejected')
      }

      if (
        run.leaseFencingToken === null ||
        run.leaseFencingToken !== payload.leaseFencingToken
      ) {
        throw new RunControlConflictError('Stale lease fencing token rejected for MCP handoff')
      }

      if (run.leaseExpiresAt !== null && Date.parse(run.leaseExpiresAt) <= clock()) {
        throw new RunControlConflictError('Expired lease cannot submit MCP handoff')
      }

      const nextState = STATUS_TO_RUN_STATE[payload.status]
      const isTerminal = payload.status === 'completed' || payload.status === 'failed'
      const nowIso = new Date(clock()).toISOString()
      const sanitizedSummary = sanitizeSummary(payload.verifiedProgress, 240)

      runStore.updateRun(run.runId, {
        state: nextState,
        handoffSummary: sanitizedSummary,
        lastToolSummary: `Submitted MCP ${payload.status} handoff`,
        blocker:
          payload.status === 'blocked'
            ? sanitizeSummary(payload.openQuestions[0] ?? 'Blocked per MCP handoff', 200)
            : isTerminal
              ? null
              : run.blocker,
        requiresReconciliation: isTerminal ? false : run.requiresReconciliation,
        terminalConfirmedAt: isTerminal ? nowIso : run.terminalConfirmedAt,
      })

      if (isTerminal) {
        runStore.settleReservation(run.runId)
      }

      const event = runStore.appendActivityEvent({
        projectId: run.projectId,
        kind: 'mcp_handoff',
        actor: 'agent_mcp',
        runId: run.runId,
        bindingId: run.bindingId,
        summary: sanitizeSummary(`MCP ${payload.status} handoff: ${sanitizedSummary}`, 240),
      })

      const detailsObj = {
        artifacts: payload.artifacts,
        rejectedPaths: payload.rejectedPaths,
        openQuestions: payload.openQuestions,
        nextCheck: payload.nextCheck,
      }
      runStore.saveMcpHandoff({
        idempotencyKey: payload.idempotencyKey,
        runId: run.runId,
        assignmentId: run.assignmentId,
        bindingId: run.bindingId,
        leaseFencingToken: payload.leaseFencingToken,
        status: payload.status,
        payloadHash,
        summary: event.summary,
        detailsJson: JSON.stringify(detailsObj),
      })

      return {
        schemaVersion: 2,
        receiptId: `rcpt-${randomUUID()}`,
        idempotencyKey: payload.idempotencyKey,
        accepted: true,
        noOp: false,
        projectId: run.projectId,
        sequence: event.sequence,
        runId: run.runId,
        state: nextState,
        requiresReconciliation: false,
        confirmedAt: nowIso,
        summary: event.summary,
      }
    })
  }

  return {
    submitHandoff,
  }
}
