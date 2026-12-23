import type { DriftConflict, MemorySourceRef } from '../../contracts/memory-v1.ts'
import {
  apiJson,
  choice,
  id,
  nullable,
  shape,
  text,
  utc,
} from './shared.ts'
import { isMemoryRecord, isMemorySnapshot, isRecallBundle } from './validation.ts'

const sourceRefShape = shape<MemorySourceRef>({
  kind: choice('spec', 'code', 'run', 'pr', 'research', 'owner_review'),
  label: text,
  uri: nullable(text),
  recordedAt: utc,
})
const driftConflictShape = shape<DriftConflict>({
  id,
  projectId: id,
  title: text,
  summary: text,
  observedCodeRef: sourceRefShape,
  approvedSpecRef: sourceRefShape,
  status: choice('resolved', 'unresolved'),
  detectedAt: utc,
})

function isDriftConflict(value: unknown): value is DriftConflict {
  return (
    driftConflictShape(value) &&
    value.observedCodeRef.kind === 'code' &&
    value.approvedSpecRef.kind === 'spec'
  )
}

export type Scope = {
  projectId: string
  query: string
  recall: boolean
  bindingId?: string
}

export type CreatePrivateNoteBody = {
  projectId: string
  bindingId: string
  title: string
  summary: string
  assignmentId?: string | null
}

export async function loadLive(
  { projectId, query, recall, bindingId }: Scope,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
) {
  if (!projectId && (query || recall))
    throw new Error('Select a project first.')
  const trimmedBinding = bindingId?.trim() ?? ''
  const queryParams = new URLSearchParams({ projectId, q: query })
  if (!recall && trimmedBinding) queryParams.set('bindingId', trimmedBinding)
  const params = projectId ? '?' + queryParams : ''
  const response = await apiJson(
    '/api/v1/memory' + (recall ? '/recall' : '') + params,
    signal,
    undefined,
    fetchImpl,
  )
  if (recall) {
    if (isRecallBundle(response, projectId, query)) return response
  } else if (
    isMemorySnapshot(response, 'live') &&
    (!projectId || response.projects.some((p) => p.id === projectId))
  )
    return response
  throw new Error('Invalid memory response.')
}

export async function createPrivateNote(
  body: CreatePrivateNoteBody,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
) {
  const response = await apiJson(
    '/api/v1/memory/private-notes',
    signal,
    body,
    fetchImpl,
  )
  if (
    isMemoryRecord(response) &&
    response.layer === 'private_note' &&
    response.projectId === body.projectId &&
    response.bindingId === body.bindingId
  )
    return response
  throw new Error('Invalid memory response.')
}

export async function resolveDriftConflict(
  conflictId: string,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
) {
  const trimmed = conflictId.trim()
  if (!trimmed) throw new Error('Invalid drift conflict ID.')
  const response = await apiJson(
    '/api/v1/memory/drift-conflicts/' + encodeURIComponent(trimmed) + '/resolve',
    signal,
    {},
    fetchImpl,
  )
  if (
    isDriftConflict(response) &&
    response.id === trimmed &&
    response.status === 'resolved'
  ) {
    return response
  }
  throw new Error('Invalid memory response.')
}
