import {
  advisoryScorecardFixture,
  overCapBacklogFixture,
  quietSourceFixture,
  repeatedDiscoveryFixture,
  researchFixture,
} from '../../contracts/research-fixtures.ts'
import type { ResearchSnapshot } from '../../contracts/research-v1.ts'
import { validateResearchSnapshot } from './validation.ts'

export const RESEARCH_FIXTURES = {
  'Active shortlist': researchFixture,
  'Quiet source': quietSourceFixture,
  'Over-cap backlog': overCapBacklogFixture,
  'Repeated discovery': repeatedDiscoveryFixture,
  'Advisory scorecard': advisoryScorecardFixture,
} as const satisfies Record<string, () => ResearchSnapshot>

export type ResearchFixtureName = keyof typeof RESEARCH_FIXTURES

export function loadResearchFixture(
  name: ResearchFixtureName,
): ResearchSnapshot {
  const snapshot = RESEARCH_FIXTURES[name]()
  if (!validateResearchSnapshot(snapshot, 'fixture')) {
    throw new Error(`Invalid research fixture: ${name}`)
  }
  return snapshot
}
