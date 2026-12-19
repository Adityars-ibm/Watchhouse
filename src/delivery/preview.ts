import {
  deliveryFixture,
  ineligibleVotesFixture,
  multiPrArchiveFixture,
  specNotApprovedFixture,
  staleRevisionFixture,
} from '../../contracts/delivery-fixtures.ts'
import type { DeliverySnapshot } from '../../contracts/delivery-v1.ts'
import { validateDeliverySnapshot } from './validation.ts'

export const DELIVERY_FIXTURES = {
  'Queued merge': deliveryFixture,
  'Spec not approved': specNotApprovedFixture,
  'Ineligible votes': ineligibleVotesFixture,
  'Stale revision': staleRevisionFixture,
  'Multi-PR archive': multiPrArchiveFixture,
} as const satisfies Record<string, () => DeliverySnapshot>

export type DeliveryFixtureName = keyof typeof DELIVERY_FIXTURES

export function loadDeliveryFixture(
  name: DeliveryFixtureName,
): DeliverySnapshot {
  const snapshot = DELIVERY_FIXTURES[name]()
  if (!validateDeliverySnapshot(snapshot, 'fixture')) {
    throw new Error(`Invalid delivery fixture: ${name}`)
  }
  return snapshot
}
