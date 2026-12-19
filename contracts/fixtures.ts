import type { OfficeSnapshot } from './office-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-18T08:30:00Z')

// Deterministic clocks let both teams replay the same snapshot without network access.
export function fixture(now = DEFAULT_NOW): OfficeSnapshot {
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    projects: [
      {
        id: 'atlas', name: 'Atlas', observedAt: ago(4), status: 'ok',
        agents: [
          {
            profileId: 'nova', bindingId: 'atlas-nova', name: 'Nova', role: 'research',
            runs: [{
              id: 'a1', task: 'Present digest experiment', state: 'running',
              room: 'design', startedAt: ago(80), lastToolSummary: 'Read research brief', blocker: null,
            }],
          },
          {
            profileId: 'ada', bindingId: 'atlas-ada', name: 'Ada', role: 'backend',
            runs: [{
              id: 'a2', task: 'Reproduce retry failure', state: 'blocked',
              room: 'backend', startedAt: ago(120), lastToolSummary: null, blocker: 'Waiting for a test environment',
            }],
          },
          { profileId: 'sage', bindingId: 'atlas-sage', name: 'Sage', role: 'qa', runs: [] },
        ],
      },
      {
        id: 'beacon', name: 'Beacon', observedAt: ago(50), status: 'unavailable',
        agents: [{
          profileId: 'nova', bindingId: 'beacon-nova', name: 'Nova', role: 'research',
          runs: [{
            id: 'b1', task: 'Compare search latency', state: 'waiting',
            room: 'research', startedAt: ago(400), lastToolSummary: null, blocker: null,
          }],
        }],
      },
    ],
  }
}

export function recovery(now = DEFAULT_NOW): OfficeSnapshot {
  const snapshot = fixture(now)
  const beacon = snapshot.projects[1]
  if (beacon.status === 'forbidden') throw new Error('Expected beacon project in recovery fixture')
  beacon.observedAt = snapshot.snapshotAt
  beacon.status = 'ok'
  const run = beacon.agents[0].runs[0]
  if (run.state === 'blocked') throw new Error('Expected non-blocked beacon run in recovery fixture')
  run.state = 'running'
  return snapshot
}

export function emptyFixture(now = DEFAULT_NOW): OfficeSnapshot {
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: new Date(now).toISOString(),
    projects: [],
  }
}

export function edgeCasesFixture(now = DEFAULT_NOW): OfficeSnapshot {
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    projects: [
      {
        id: 'cipher',
        name: 'Cipher',
        observedAt: null,
        status: 'forbidden',
        agents: [],
      },
      {
        id: 'delta',
        name: 'Delta',
        observedAt: ago(3),
        status: 'ok',
        agents: [
          {
            profileId: 'echo',
            bindingId: 'delta-echo',
            name: 'Echo',
            role: 'unknown',
            runs: [
              {
                id: 'd1',
                task: null,
                state: 'running',
                room: null,
                startedAt: ago(90),
                lastToolSummary: null,
                blocker: null,
              },
              {
                id: 'd2',
                task: null,
                state: 'unknown',
                room: null,
                startedAt: null,
                lastToolSummary: null,
                blocker: null,
              },
            ],
          },
        ],
      },
    ],
  }
}
