import {
  evaluationsFixture,
  governanceFixture,
} from '../../contracts/governance-fixtures.ts'
import type {
  EvaluationSnapshot,
  GovernanceSnapshot,
} from '../../contracts/governance-v1.ts'
import {
  validateEvaluationSnapshot,
  validateGovernanceSnapshot,
} from './validation.ts'

export const GOVERNANCE_FIXTURES = ['atlas-story'] as const
export type GovernanceFixtureName = (typeof GOVERNANCE_FIXTURES)[number]

export function loadGovernanceFixture(name: string): {
  governance: GovernanceSnapshot
  evaluations: EvaluationSnapshot
} {
  void name
  const governance = governanceFixture()
  const evaluations = evaluationsFixture()
  if (!validateGovernanceSnapshot(governance, 'fixture')) {
    throw new Error('Governance fixture failed contract validation.')
  }
  if (!validateEvaluationSnapshot(evaluations, 'fixture')) {
    throw new Error('Evaluations fixture failed contract validation.')
  }
  return { governance, evaluations }
}
