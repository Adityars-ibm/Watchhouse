import { apiJson } from './shared.ts'
import { isMemoryRecord, isMemorySnapshot, isRecallBundle } from './validation.ts'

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
