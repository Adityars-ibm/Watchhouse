import type {
  DispatchRunRequest,
  ProjectControlCommandRequest,
  RunCommandRequest,
  RunControlSnapshot,
  RunDetail,
} from '../../contracts/run-control-v2.ts'
import {
  canProjectControl,
  canRunControl,
  isCommandReceipt,
  isRunControlSnapshot,
  isRunDetail,
  requiresConfirmation,
  rooms,
} from './validation.ts'

export type Intent =
  | {
      kind: 'project'
      projectId: string
      command: ProjectControlCommandRequest['command']
    }
  | {
      kind: 'run'
      projectId: string
      runId: string
      command: RunCommandRequest['command']
    }
  | { kind: 'dispatch'; projectId: string; command: 'dispatch' }
export type Submission =
  | { kind: 'project'; projectId: string; body: ProjectControlCommandRequest }
  | { kind: 'run'; projectId: string; runId: string; body: RunCommandRequest }
  | { kind: 'dispatch'; projectId: string; body: DispatchRunRequest }

export function allowed(data: RunControlSnapshot, intent: Intent) {
  const project = data.projects.find((p) => p.projectId === intent.projectId)
  if (!project) return false
  if (intent.kind === 'run') {
    const run = data.runs.find((r) => r.runId === intent.runId)
    return (
      !!run && canRunControl(project, data.capabilities, run, intent.command)
    )
  }
  return canProjectControl(project, data.capabilities, intent.command)
}

export function validSubmission(data: RunControlSnapshot, request: Submission) {
  const { body, projectId } = request
  if (!body.idempotencyKey?.trim()) return false
  if (request.kind === 'dispatch') {
    const b = request.body
    const p = data.projects.find((p) => p.projectId === projectId)
    const spend = b.estimatedSpendUsd ?? 0,
      tokens = b.estimatedTokens ?? 0
    return (
      !!p &&
      b.projectId === projectId &&
      allowed(data, { kind: 'dispatch', projectId, command: 'dispatch' }) &&
      !!b.bindingId?.trim() &&
      !!b.taskLabel?.trim() &&
      (!b.room || rooms.includes(b.room)) &&
      Number.isFinite(spend) &&
      spend >= 0 &&
      Number.isSafeInteger(tokens) &&
      tokens >= 0 &&
      (p.budget.spendCapUsd <= 0 ||
        spend + p.budget.spendUsd <= p.budget.spendCapUsd) &&
      (p.budget.tokenCap <= 0 ||
        tokens + p.budget.tokensUsed <= p.budget.tokenCap)
    )
  }
  const { command, confirmed, reason } = request.body
  if (!reason?.trim() || (requiresConfirmation(command) && confirmed !== true))
    return false
  if (request.kind === 'run')
    return (
      ['cancel', 'reconcile'].includes(command) &&
      allowed(data, { ...request, command: request.body.command })
    )
  return (
    ['pause', 'resume', 'freeze', 'unfreeze'].includes(command) &&
    allowed(data, { ...request, command: request.body.command })
  )
}

export class RunsError extends Error {
  status: number
  constructor(status: number) {
    super(
      status === 401
        ? 'Owner session required.'
        : status === 403
          ? 'Access denied.'
          : status === 404
            ? 'Run not found.'
            : status === 409
              ? 'Command conflict. Refresh before reviewing the run again.'
            : status === 422
              ? 'Control refused. Check permissions, capacity and budgets.'
              : status === 200
                ? 'Invalid run control response.'
                : 'Run control unavailable.',
    )
    this.status = status
  }
}
export function runsClient(fetchImpl: typeof fetch = fetch) {
  async function send(
    path: string,
    signal: AbortSignal,
    body?: unknown,
    authorization?: string,
  ) {
    const response = await fetchImpl('/api/v1/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      method: body || authorization ? 'POST' : 'GET',
      headers: authorization
        ? { Authorization: authorization }
        : body
          ? { 'Content-Type': 'application/json' }
          : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    if (response.status !== 200) throw new RunsError(response.status)
    return response
  }
  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new RunsError(200)
    }
  }
  return {
    async load(signal: AbortSignal) {
      const data = await json(await send('runs', signal))
      if (!isRunControlSnapshot(data, 'live')) throw new RunsError(200)
      return data
    },
    async loadRunDetail(runId: string, signal: AbortSignal): Promise<RunDetail> {
      const data = await json(
        await send('runs/' + encodeURIComponent(runId), signal),
      )
      if (!isRunDetail(data)) throw new RunsError(200)
      return data
    },
    async submit(
      data: RunControlSnapshot,
      request: Submission,
      signal: AbortSignal,
    ) {
      if (data.source !== 'live' || !validSubmission(data, request))
        throw new RunsError(422)
      const path =
        request.kind === 'dispatch'
          ? 'dispatch'
          : request.kind === 'run'
            ? encodeURIComponent(request.runId) + '/command'
            : 'projects/' + encodeURIComponent(request.projectId) + '/command'
      const result = await json(
        await send('runs/' + path, signal, request.body),
      )
      if (
        !isCommandReceipt(result) ||
        result.idempotencyKey !== request.body.idempotencyKey ||
        result.projectId !== request.projectId ||
        (request.kind === 'run' && result.runId !== request.runId) ||
        (request.kind === 'project' && result.runId !== null)
      )
        throw new RunsError(200)
      return result
    },
    async session(secret: string, signal: AbortSignal) {
      await send('auth/session', signal, undefined, 'Bearer ' + secret)
    },
  }
}
