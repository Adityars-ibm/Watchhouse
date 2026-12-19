import {
  blindRoundOneFixture,
  deadlockEscalationFixture,
  demoScopeChangeFixture,
  duplicateAcceptanceFixture,
  roomsFixture,
} from '../../contracts/rooms-fixtures.ts'
import type { DesignRoomsSnapshot } from '../../contracts/rooms-v1.ts'
import { validateDesignRoomsSnapshot } from './validation.ts'

export const ROOM_FIXTURES = {
  'All rooms': roomsFixture,
  'Blind round 1': blindRoundOneFixture,
  'Deadlock escalation': deadlockEscalationFixture,
  'Duplicate acceptance': duplicateAcceptanceFixture,
  'Demo scope change': demoScopeChangeFixture,
} as const satisfies Record<string, () => DesignRoomsSnapshot>

export type RoomFixtureName = keyof typeof ROOM_FIXTURES

export function loadRoomFixture(name: RoomFixtureName): DesignRoomsSnapshot {
  const snapshot = ROOM_FIXTURES[name]()
  if (!validateDesignRoomsSnapshot(snapshot, 'fixture')) {
    throw new Error(`Invalid design rooms fixture: ${name}`)
  }
  return snapshot
}
