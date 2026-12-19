import type { ResearchSnapshot } from './research-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T14:00:00Z')

export function researchFixture(now = DEFAULT_NOW): ResearchSnapshot {
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    projects: [
      { id: 'atlas', name: 'Atlas' },
      { id: 'beacon', name: 'Beacon' },
    ],
    feeds: [
      {
        feedId: 'feed-atlas-releases',
        projectId: 'atlas',
        name: 'Dependency release notes',
        sourceKind: 'repo_releases',
        scheduleOwner: 'nova',
        autonomyRequired: 4,
        enabled: true,
        lastContentHash: 'sha256:rel-101',
        lastCheckedAt: ago(2),
        quietNoChange: false,
        runsSubmitted: 1,
      },
      {
        feedId: 'feed-beacon-manual',
        projectId: 'beacon',
        name: 'On-demand benchmark brief',
        sourceKind: 'manual',
        scheduleOwner: 'nova',
        autonomyRequired: 1,
        enabled: true,
        lastContentHash: 'sha256:man-002',
        lastCheckedAt: ago(1),
        quietNoChange: false,
        runsSubmitted: 1,
      },
    ],
    pitches: [
      {
        pitchId: 'pitch-1',
        projectId: 'atlas',
        projectName: 'Atlas',
        title: 'Digest batching for notification retries',
        normalizedSignalKey: 'atlas:retry-digest-batch',
        reach: 80,
        impact: 3,
        confidence: 0.8,
        effort: 4,
        score: 48,
        unblocksExistingWork: true,
        assumptions: ['Current retry spikes occur within 5-minute bursts.'],
        counterevidence: ['Batching delays urgent failure alerts by up to 2 minutes.'],
        reversibleExperiment: 'Shadow-batch 10% of non-critical alerts for 48h.',
        status: 'shortlisted',
        linkedDecisionId: null,
        corroboratingSources: ['release-notes-v2.1'],
        untrustedExternal: true,
        directImplementationBlocked: true,
        createdAt: ago(6),
      },
      {
        pitchId: 'pitch-2',
        projectId: 'beacon',
        projectName: 'Beacon',
        title: 'Query plan caching for cold searches',
        normalizedSignalKey: 'beacon:query-plan-cache',
        reach: 60,
        impact: 2,
        confidence: 0.7,
        effort: 3,
        score: 28,
        unblocksExistingWork: false,
        assumptions: ['Cold queries repeat across owner dashboards.'],
        counterevidence: ['Adds memory pressure under large multi-project rosters.'],
        reversibleExperiment: 'Read-only hit-rate probe over 1 day.',
        status: 'shortlisted',
        linkedDecisionId: null,
        corroboratingSources: ['manual-benchmark-brief'],
        untrustedExternal: true,
        directImplementationBlocked: true,
        createdAt: ago(4),
      },
    ],
    budgets: [
      {
        projectId: 'atlas',
        weekKey: '2026-W51',
        openPitches: 1,
        openCap: 3,
        weeklyPitches: 1,
        weeklyCap: 3,
        spendUsd: 1.2,
        spendCapUsd: 10,
        tokensUsed: 42_000,
        tokenCap: 250_000,
        exhausted: false,
      },
      {
        projectId: 'beacon',
        weekKey: '2026-W51',
        openPitches: 1,
        openCap: 3,
        weeklyPitches: 1,
        weeklyCap: 3,
        spendUsd: 0,
        spendCapUsd: 8,
        tokensUsed: 38_000,
        tokenCap: 200_000,
        exhausted: false,
      },
    ],
    scorecards: [
      {
        agentId: 'sage',
        projectId: 'atlas',
        evaluatedExamples: 14,
        usefulFindings: 12,
        missedDefects: 1,
        falsePositives: 1,
        costPerFindingUsd: 0.28,
        advisoryOnly: true,
        autoPromotionAllowed: false,
      },
    ],
  }
}

export function quietSourceFixture(now = DEFAULT_NOW): ResearchSnapshot {
  const snap = researchFixture(now)
  snap.feeds[0] = {
    ...snap.feeds[0],
    quietNoChange: true,
    runsSubmitted: 0,
  }
  return snap
}

export function overCapBacklogFixture(now = DEFAULT_NOW): ResearchSnapshot {
  const snap = researchFixture(now)
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
  snap.budgets[0].openPitches = 3
  snap.budgets[0].weeklyPitches = 3
  snap.pitches.push(
    {
      ...snap.pitches[0],
      pitchId: 'pitch-2a',
      title: 'Telemetry compression option',
      normalizedSignalKey: 'atlas:telemetry-compress',
      score: 36,
      createdAt: ago(5),
    },
    {
      ...snap.pitches[0],
      pitchId: 'pitch-3a',
      title: 'Schema migration dry-run cache',
      normalizedSignalKey: 'atlas:migration-cache',
      score: 30,
      createdAt: ago(4),
    },
    {
      ...snap.pitches[0],
      pitchId: 'pitch-4-overflow',
      title: 'Fourth weekly proposal (waiting in backlog)',
      normalizedSignalKey: 'atlas:fourth-proposal',
      score: 22,
      status: 'backlog_overflow',
      createdAt: ago(1),
    },
  )
  return snap
}

export function repeatedDiscoveryFixture(now = DEFAULT_NOW): ResearchSnapshot {
  const snap = researchFixture(now)
  snap.pitches[0] = {
    ...snap.pitches[0],
    title: 'Global shared credential pool (previously declined)',
    normalizedSignalKey: 'atlas:shared-cred-pool',
    status: 'reconsideration',
    linkedDecisionId: 'dec-declined-isolation-1',
    corroboratingSources: ['prior-decline-record', 'new-external-paper'],
  }
  return snap
}

export function advisoryScorecardFixture(now = DEFAULT_NOW): ResearchSnapshot {
  const snap = researchFixture(now)
  snap.scorecards = [
    {
      agentId: 'sage',
      projectId: 'atlas',
      evaluatedExamples: 25,
      usefulFindings: 24,
      missedDefects: 0,
      falsePositives: 1,
      costPerFindingUsd: 0.19,
      advisoryOnly: true,
      autoPromotionAllowed: false,
    },
  ]
  return snap
}
