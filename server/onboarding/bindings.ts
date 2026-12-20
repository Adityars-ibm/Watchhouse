import type { BindingEntry } from '../dam/bindings-loader.ts'
import type { RegistrySnapshot } from '../../contracts/registry-v1.ts'
import { IntakeError } from './github.ts'

export function effectiveBindings(file: BindingEntry[], snapshot: RegistrySnapshot, owner: string) {
  const retired = new Set(
    snapshot.bindings
      .filter((b) => b.status === 'retired')
      .flatMap((b) => [b.bindingId, b.damAgentId]),
  )
  const result = file.filter((b) => !retired.has(b.bindingId))
  for (const b of snapshot.bindings) {
    if (b.status !== 'active') continue
    const p = snapshot.projects.find((p) => p.id === b.projectId)
    const profile = snapshot.profiles.find((p) => p.id === b.profileId)
    if (!p || !profile) throw new IntakeError(409, 'Missing Registry profile or project.')
    const legacy = result.find(
      (e) => e.bindingId === b.bindingId || (e.damAgentId ?? e.bindingId) === b.damAgentId,
    )
    if (legacy) {
      if (
        legacy.projectId !== b.projectId ||
        legacy.profileId !== b.profileId ||
        legacy.bindingId !== b.damAgentId ||
        (legacy.allowedOwnerIds?.length && !legacy.allowedOwnerIds.includes(owner))
      )
        throw new IntakeError(409, 'Conflicting DAM assignment. Check the existing bindings.')
      result.splice(result.indexOf(legacy), 1)
    }
    const assignedRoom = {
      manager: 'management',
      research_lead: 'research',
      research: 'research',
      architect: 'design',
      backend: 'backend',
      ui: 'ui',
      qa: 'review',
      security: 'review',
    } as const
    result.push({
      defaultRoom: legacy?.defaultRoom ?? assignedRoom[b.role],
      projectId: p.id,
      projectName: p.name,
      profileId: profile.id,
      displayName: profile.name,
      bindingId: b.bindingId,
      damAgentId: b.damAgentId,
      role: b.role === 'research_lead' ? 'research' : b.role,
      allowedOwnerIds: [owner],
    })
  }
  return result
}
