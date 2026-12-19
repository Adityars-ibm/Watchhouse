import { apiJson } from './shared.ts'
import { isMemorySnapshot, isRecallBundle } from './validation.ts'

export type Scope = { projectId: string; query: string; recall: boolean }

export async function loadLive(
  { projectId, query, recall }: Scope,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
) {
  if (!projectId && (query || recall))
    throw new Error('Select a project first.')
  const params = projectId
    ? '?' + new URLSearchParams({ projectId, q: query })
    : ''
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
