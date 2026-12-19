import type {
  ResearchBudgetSummary,
  ResearchFeedConfig,
  ResearchPitch,
  ResearchPitchStatus,
  ResearchSnapshot,
  ReviewerScorecard,
} from '../../contracts/research-v1.ts'
import {
  array,
  bool,
  choice,
  count,
  id,
  nullable,
  shape,
  text,
  utc,
} from '../memory/shared.ts'

export const PITCH_STATUSES = [
  'shortlisted',
  'backlog_overflow',
  'sent_to_planning',
  'declined',
  'reconsideration',
] as const satisfies readonly ResearchPitchStatus[]

export const FEED_SOURCE_KINDS = [
  'rss',
  'repo_releases',
  'metrics',
  'manual',
] as const satisfies readonly ResearchFeedConfig['sourceKind'][]

export const pitchStatusLabels: Record<ResearchPitchStatus, string> = {
  shortlisted: 'Shortlisted',
  backlog_overflow: 'Backlog overflow',
  sent_to_planning: 'Sent to planning',
  declined: 'Declined',
  reconsideration: 'Reconsideration',
}

export const feedSourceKindLabels: Record<
  ResearchFeedConfig['sourceKind'],
  string
> = {
  rss: 'RSS feed',
  repo_releases: 'Repo releases',
  metrics: 'Metrics',
  manual: 'Manual brief',
}

const nonNegNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0

const positiveNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0

const unitInterval = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

const projectSummaryShape = shape<ResearchSnapshot['projects'][number]>({
  id,
  name: text,
})

const feedShape = shape<ResearchFeedConfig>({
  feedId: id,
  projectId: id,
  name: text,
  sourceKind: choice(...FEED_SOURCE_KINDS),
  scheduleOwner: text,
  autonomyRequired: choice(1, 4),
  enabled: bool,
  lastContentHash: nullable(text),
  lastCheckedAt: nullable(utc),
  quietNoChange: bool,
  runsSubmitted: count,
})

const pitchShape = shape<ResearchPitch>({
  pitchId: id,
  projectId: id,
  projectName: text,
  title: text,
  normalizedSignalKey: text,
  reach: nonNegNumber,
  impact: nonNegNumber,
  confidence: unitInterval,
  effort: positiveNumber,
  score: nonNegNumber,
  unblocksExistingWork: bool,
  assumptions: array(text),
  counterevidence: array(text),
  reversibleExperiment: text,
  status: choice(...PITCH_STATUSES),
  linkedDecisionId: nullable(id),
  corroboratingSources: array(text),
  untrustedExternal: choice(true),
  directImplementationBlocked: choice(true),
  createdAt: utc,
})

const budgetShape = shape<ResearchBudgetSummary>({
  projectId: id,
  weekKey: text,
  openPitches: count,
  openCap: (v) => count(v) && (v as number) > 0,
  weeklyPitches: count,
  weeklyCap: (v) => count(v) && (v as number) > 0,
  spendUsd: nonNegNumber,
  spendCapUsd: positiveNumber,
  tokensUsed: count,
  tokenCap: (v) => count(v) && (v as number) > 0,
  exhausted: bool,
})

const scorecardShape = shape<ReviewerScorecard>({
  agentId: id,
  projectId: id,
  evaluatedExamples: count,
  usefulFindings: count,
  missedDefects: count,
  falsePositives: count,
  costPerFindingUsd: nonNegNumber,
  advisoryOnly: choice(true),
  autoPromotionAllowed: choice(false),
})

const snapshotShape = shape<ResearchSnapshot>({
  schemaVersion: choice(1),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  projects: array(projectSummaryShape),
  feeds: array(feedShape),
  pitches: array(pitchShape),
  budgets: array(budgetShape),
  scorecards: array(scorecardShape),
})

function hasUnique<T>(items: T[], getKey: (item: T) => string): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const k = getKey(item)
    if (seen.has(k)) return false
    seen.add(k)
  }
  return true
}

export function computeRiceScore(
  reach: number,
  impact: number,
  confidence: number,
  effort: number,
): number {
  if (!(effort > 0)) throw new Error('RICE effort must be strictly positive.')
  return (reach * impact * confidence) / effort
}

export function usagePercent(used: number, cap: number): number {
  if (!(cap > 0)) return 100
  return Math.min(100, Math.max(0, Math.round((used / cap) * 100)))
}

export function validateResearchSnapshot(
  value: unknown,
  source?: ResearchSnapshot['source'],
): value is ResearchSnapshot {
  if (!snapshotShape(value)) return false
  if (source !== undefined && value.source !== source) return false

  if (!hasUnique(value.projects, (p) => p.id)) return false
  if (!hasUnique(value.feeds, (f) => f.feedId)) return false
  if (!hasUnique(value.pitches, (p) => p.pitchId)) return false
  if (!hasUnique(value.budgets, (b) => `${b.projectId}:${b.weekKey}`)) {
    return false
  }
  if (!hasUnique(value.scorecards, (s) => `${s.agentId}:${s.projectId}`)) {
    return false
  }

  for (const feed of value.feeds) {
    // Quiet source precheck must submit zero model runs.
    if (feed.quietNoChange && feed.runsSubmitted !== 0) return false
  }

  for (const pitch of value.pitches) {
    if (!(pitch.effort > 0)) return false
    if (pitch.untrustedExternal !== true) return false
    if (pitch.directImplementationBlocked !== true) return false
    // Reconsideration pitches must link back to the prior declined decision.
    if (pitch.status === 'reconsideration' && pitch.linkedDecisionId === null) {
      return false
    }
  }

  for (const card of value.scorecards) {
    if (card.advisoryOnly !== true) return false
    if (card.autoPromotionAllowed !== false) return false
  }

  return true
}

export function filterResearchSnapshot(
  snapshot: ResearchSnapshot,
  projectId: string,
): {
  feeds: ResearchFeedConfig[]
  pitches: ResearchPitch[]
  budgets: ResearchBudgetSummary[]
  scorecards: ReviewerScorecard[]
} {
  const matches = (idValue: string) => !projectId || idValue === projectId
  return {
    feeds: snapshot.feeds.filter((f) => matches(f.projectId)),
    pitches: snapshot.pitches
      .filter((p) => matches(p.projectId))
      .toSorted((a, b) => b.score - a.score),
    budgets: snapshot.budgets.filter((b) => matches(b.projectId)),
    scorecards: snapshot.scorecards.filter((s) => matches(s.projectId)),
  }
}

export function isBudgetAtCap(budget: ResearchBudgetSummary): boolean {
  return (
    budget.exhausted ||
    budget.openPitches >= budget.openCap ||
    budget.weeklyPitches >= budget.weeklyCap ||
    budget.spendUsd >= budget.spendCapUsd ||
    budget.tokensUsed >= budget.tokenCap
  )
}
