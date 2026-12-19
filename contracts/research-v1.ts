// Shared v1 contract for 09 add-bounded-research.
// Enforces Autonomy Level 1 (on-demand) vs Level 4 (unattended scheduled),
// quiet-source precheck, deduplication against prior/declined ideas,
// RICE scoring (positive effort), weekly/open pitch caps, planning-only
// routing, and advisory-only reviewer scorecards (zero auto-promotion).

export type ResearchPitchStatus =
  | 'shortlisted'
  | 'backlog_overflow'
  | 'sent_to_planning'
  | 'declined'
  | 'reconsideration'

export type ResearchFeedConfig = {
  feedId: string
  projectId: string
  name: string
  sourceKind: 'rss' | 'repo_releases' | 'metrics' | 'manual'
  scheduleOwner: string
  autonomyRequired: 1 | 4
  enabled: boolean
  lastContentHash: string | null
  lastCheckedAt: string | null
  quietNoChange: boolean
  runsSubmitted: number
}

export type ResearchPitch = {
  pitchId: string
  projectId: string
  projectName: string
  title: string
  normalizedSignalKey: string
  reach: number
  impact: number
  confidence: number // 0..1
  effort: number // strictly > 0
  score: number // (reach * impact * confidence) / effort
  unblocksExistingWork: boolean
  assumptions: string[]
  counterevidence: string[]
  reversibleExperiment: string
  status: ResearchPitchStatus
  linkedDecisionId: string | null
  corroboratingSources: string[]
  untrustedExternal: true
  directImplementationBlocked: true
  createdAt: string
}

export type ResearchBudgetSummary = {
  projectId: string
  weekKey: string
  openPitches: number
  openCap: number
  weeklyPitches: number
  weeklyCap: number
  spendUsd: number
  spendCapUsd: number
  tokensUsed: number
  tokenCap: number
  exhausted: boolean
}

export type ReviewerScorecard = {
  agentId: string
  projectId: string
  evaluatedExamples: number
  usefulFindings: number
  missedDefects: number
  falsePositives: number
  costPerFindingUsd: number
  advisoryOnly: true
  autoPromotionAllowed: false
}

export type ResearchSnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'live'
  snapshotAt: string
  projects: Array<{ id: string; name: string }>
  feeds: ResearchFeedConfig[]
  pitches: ResearchPitch[]
  budgets: ResearchBudgetSummary[]
  scorecards: ReviewerScorecard[]
}
