import type { DatabaseSync } from 'node:sqlite'
import type {
  ResearchFeedConfig,
  ResearchPitch,
  ResearchPitchStatus,
  ReviewerScorecard,
} from '../../contracts/research-v1.ts'

export type StoredResearchPitch = ResearchPitch & {
  weekKey: string
}

export type StoredResearchBudget = {
  projectId: string
  weekKey: string
  openCap: number
  weeklyCap: number
  spendUsd: number
  spendCapUsd: number
  tokensUsed: number
  tokenCap: number
  agentSpendUsd: number
  agentSpendCapUsd: number
  agentTokensUsed: number
  agentTokenCap: number
}

export type ResearchIdempotencyRecord = {
  idempotencyKey: string
  operation: string
  payloadHash: string
  responseJson: string
  createdAt: string
}

export type ResearchStoreOptions = {
  db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  clock?: () => number
}

export type ResearchStore = {
  transaction<T>(fn: () => T): T
  upsertFeed(feed: ResearchFeedConfig): void
  getFeed(feedId: string): ResearchFeedConfig | null
  listFeeds(projectId?: string): ResearchFeedConfig[]
  insertPitch(pitch: StoredResearchPitch): void
  updatePitch(pitch: StoredResearchPitch): void
  getPitch(pitchId: string): StoredResearchPitch | null
  getPitchBySignalKey(projectId: string, normalizedSignalKey: string): StoredResearchPitch | null
  listPitches(projectId?: string): StoredResearchPitch[]
  upsertBudget(budget: StoredResearchBudget): void
  getBudget(projectId: string, weekKey: string): StoredResearchBudget | null
  listBudgets(projectId?: string): StoredResearchBudget[]
  upsertScorecard(scorecard: ReviewerScorecard): void
  listScorecards(projectId?: string): ReviewerScorecard[]
  getIdempotency(key: string): ResearchIdempotencyRecord | null
  saveIdempotency(
    key: string,
    operation: string,
    payloadHash: string,
    response: unknown,
  ): void
}

type FeedRow = {
  feed_id: string
  project_id: string
  name: string
  source_kind: ResearchFeedConfig['sourceKind']
  schedule_owner: string
  autonomy_required: number
  enabled: number
  last_content_hash: string | null
  last_checked_at: string | null
  quiet_no_change: number
  runs_submitted: number
}

type PitchRow = {
  pitch_id: string
  project_id: string
  project_name: string
  title: string
  normalized_signal_key: string
  reach: number
  impact: number
  confidence: number
  effort: number
  score: number
  unblocks_existing_work: number
  assumptions_json: string
  counterevidence_json: string
  reversible_experiment: string
  status: ResearchPitchStatus
  linked_decision_id: string | null
  corroborating_sources_json: string
  untrusted_external: number
  direct_implementation_blocked: number
  week_key: string
  created_at: string
}

type BudgetRow = {
  project_id: string
  week_key: string
  open_cap: number
  weekly_cap: number
  spend_usd: number
  spend_cap_usd: number
  tokens_used: number
  token_cap: number
  agent_spend_usd: number
  agent_spend_cap_usd: number
  agent_tokens_used: number
  agent_token_cap: number
}

type ScorecardRow = {
  agent_id: string
  project_id: string
  evaluated_examples: number
  useful_findings: number
  missed_defects: number
  false_positives: number
  cost_per_finding_usd: number
  advisory_only: number
  auto_promotion_allowed: number
}

type IdempotencyRow = {
  idempotency_key: string
  operation: string
  payload_hash: string
  response_json: string
  created_at: string
}

function mapFeed(row: FeedRow): ResearchFeedConfig {
  return {
    feedId: row.feed_id,
    projectId: row.project_id,
    name: row.name,
    sourceKind: row.source_kind,
    scheduleOwner: row.schedule_owner,
    autonomyRequired: (row.autonomy_required === 4 ? 4 : 1) as 1 | 4,
    enabled: row.enabled === 1,
    lastContentHash: row.last_content_hash,
    lastCheckedAt: row.last_checked_at,
    quietNoChange: row.quiet_no_change === 1,
    runsSubmitted: row.runs_submitted,
  }
}

function mapPitch(row: PitchRow): StoredResearchPitch {
  return {
    pitchId: row.pitch_id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    normalizedSignalKey: row.normalized_signal_key,
    reach: row.reach,
    impact: row.impact,
    confidence: row.confidence,
    effort: row.effort,
    score: row.score,
    unblocksExistingWork: row.unblocks_existing_work === 1,
    assumptions: JSON.parse(row.assumptions_json) as string[],
    counterevidence: JSON.parse(row.counterevidence_json) as string[],
    reversibleExperiment: row.reversible_experiment,
    status: row.status,
    linkedDecisionId: row.linked_decision_id,
    corroboratingSources: JSON.parse(row.corroborating_sources_json) as string[],
    untrustedExternal: true,
    directImplementationBlocked: true,
    weekKey: row.week_key,
    createdAt: row.created_at,
  }
}

function mapBudget(row: BudgetRow): StoredResearchBudget {
  return {
    projectId: row.project_id,
    weekKey: row.week_key,
    openCap: row.open_cap,
    weeklyCap: row.weekly_cap,
    spendUsd: row.spend_usd,
    spendCapUsd: row.spend_cap_usd,
    tokensUsed: row.tokens_used,
    tokenCap: row.token_cap,
    agentSpendUsd: row.agent_spend_usd,
    agentSpendCapUsd: row.agent_spend_cap_usd,
    agentTokensUsed: row.agent_tokens_used,
    agentTokenCap: row.agent_token_cap,
  }
}

function mapScorecard(row: ScorecardRow): ReviewerScorecard {
  return {
    agentId: row.agent_id,
    projectId: row.project_id,
    evaluatedExamples: row.evaluated_examples,
    usefulFindings: row.useful_findings,
    missedDefects: row.missed_defects,
    falsePositives: row.false_positives,
    costPerFindingUsd: row.cost_per_finding_usd,
    advisoryOnly: true,
    autoPromotionAllowed: false,
  }
}

export function createResearchStore(options: ResearchStoreOptions): ResearchStore {
  const { db, transaction, clock = Date.now } = options

  const upsertFeedStmt = db.prepare(`
    INSERT INTO research_feeds (
      feed_id, project_id, name, source_kind, schedule_owner,
      autonomy_required, enabled, last_content_hash, last_checked_at,
      quiet_no_change, runs_submitted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(feed_id) DO UPDATE SET
      project_id = excluded.project_id,
      name = excluded.name,
      source_kind = excluded.source_kind,
      schedule_owner = excluded.schedule_owner,
      autonomy_required = excluded.autonomy_required,
      enabled = excluded.enabled,
      last_content_hash = excluded.last_content_hash,
      last_checked_at = excluded.last_checked_at,
      quiet_no_change = excluded.quiet_no_change,
      runs_submitted = excluded.runs_submitted
  `)

  const getFeedStmt = db.prepare('SELECT * FROM research_feeds WHERE feed_id = ?')
  const listFeedsAllStmt = db.prepare(
    'SELECT * FROM research_feeds ORDER BY project_id ASC, feed_id ASC',
  )
  const listFeedsByProjectStmt = db.prepare(
    'SELECT * FROM research_feeds WHERE project_id = ? ORDER BY feed_id ASC',
  )

  const insertPitchStmt = db.prepare(`
    INSERT INTO research_pitches (
      pitch_id, project_id, project_name, title, normalized_signal_key,
      reach, impact, confidence, effort, score, unblocks_existing_work,
      assumptions_json, counterevidence_json, reversible_experiment,
      status, linked_decision_id, corroborating_sources_json,
      untrusted_external, direct_implementation_blocked, week_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
  `)

  const updatePitchStmt = db.prepare(`
    UPDATE research_pitches SET
      project_name = ?, title = ?, reach = ?, impact = ?, confidence = ?,
      effort = ?, score = ?, unblocks_existing_work = ?,
      assumptions_json = ?, counterevidence_json = ?, reversible_experiment = ?,
      status = ?, linked_decision_id = ?, corroborating_sources_json = ?,
      untrusted_external = 1, direct_implementation_blocked = 1, week_key = ?
    WHERE pitch_id = ?
  `)

  const getPitchStmt = db.prepare('SELECT * FROM research_pitches WHERE pitch_id = ?')
  const getPitchByKeyStmt = db.prepare(
    'SELECT * FROM research_pitches WHERE project_id = ? AND normalized_signal_key = ?',
  )
  const listPitchesAllStmt = db.prepare(
    'SELECT * FROM research_pitches ORDER BY score DESC, created_at DESC, pitch_id ASC',
  )
  const listPitchesByProjectStmt = db.prepare(
    'SELECT * FROM research_pitches WHERE project_id = ? ORDER BY score DESC, created_at DESC, pitch_id ASC',
  )

  const upsertBudgetStmt = db.prepare(`
    INSERT INTO research_budgets (
      project_id, week_key, open_cap, weekly_cap,
      spend_usd, spend_cap_usd, tokens_used, token_cap,
      agent_spend_usd, agent_spend_cap_usd, agent_tokens_used, agent_token_cap
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, week_key) DO UPDATE SET
      open_cap = excluded.open_cap,
      weekly_cap = excluded.weekly_cap,
      spend_usd = excluded.spend_usd,
      spend_cap_usd = excluded.spend_cap_usd,
      tokens_used = excluded.tokens_used,
      token_cap = excluded.token_cap,
      agent_spend_usd = excluded.agent_spend_usd,
      agent_spend_cap_usd = excluded.agent_spend_cap_usd,
      agent_tokens_used = excluded.agent_tokens_used,
      agent_token_cap = excluded.agent_token_cap
  `)

  const getBudgetStmt = db.prepare(
    'SELECT * FROM research_budgets WHERE project_id = ? AND week_key = ?',
  )
  const listBudgetsAllStmt = db.prepare(
    'SELECT * FROM research_budgets ORDER BY project_id ASC, week_key DESC',
  )
  const listBudgetsByProjectStmt = db.prepare(
    'SELECT * FROM research_budgets WHERE project_id = ? ORDER BY week_key DESC',
  )

  const upsertScorecardStmt = db.prepare(`
    INSERT INTO research_scorecards (
      agent_id, project_id, evaluated_examples, useful_findings,
      missed_defects, false_positives, cost_per_finding_usd,
      advisory_only, auto_promotion_allowed
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0)
    ON CONFLICT(agent_id, project_id) DO UPDATE SET
      evaluated_examples = excluded.evaluated_examples,
      useful_findings = excluded.useful_findings,
      missed_defects = excluded.missed_defects,
      false_positives = excluded.false_positives,
      cost_per_finding_usd = excluded.cost_per_finding_usd,
      advisory_only = 1,
      auto_promotion_allowed = 0
  `)

  const listScorecardsAllStmt = db.prepare(
    'SELECT * FROM research_scorecards ORDER BY project_id ASC, agent_id ASC',
  )
  const listScorecardsByProjectStmt = db.prepare(
    'SELECT * FROM research_scorecards WHERE project_id = ? ORDER BY agent_id ASC',
  )

  const getIdempStmt = db.prepare('SELECT * FROM research_idempotency WHERE idempotency_key = ?')
  const saveIdempStmt = db.prepare(`
    INSERT OR REPLACE INTO research_idempotency (
      idempotency_key, operation, payload_hash, response_json, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `)

  return {
    transaction,
    upsertFeed(feed) {
      upsertFeedStmt.run(
        feed.feedId,
        feed.projectId,
        feed.name,
        feed.sourceKind,
        feed.scheduleOwner,
        feed.autonomyRequired,
        feed.enabled ? 1 : 0,
        feed.lastContentHash,
        feed.lastCheckedAt,
        feed.quietNoChange ? 1 : 0,
        feed.runsSubmitted,
      )
    },
    getFeed(feedId) {
      const row = getFeedStmt.get(feedId) as FeedRow | undefined
      return row ? mapFeed(row) : null
    },
    listFeeds(projectId) {
      const rows = (
        projectId ? listFeedsByProjectStmt.all(projectId) : listFeedsAllStmt.all()
      ) as FeedRow[]
      return rows.map(mapFeed)
    },
    insertPitch(pitch) {
      insertPitchStmt.run(
        pitch.pitchId,
        pitch.projectId,
        pitch.projectName,
        pitch.title,
        pitch.normalizedSignalKey,
        pitch.reach,
        pitch.impact,
        pitch.confidence,
        pitch.effort,
        pitch.score,
        pitch.unblocksExistingWork ? 1 : 0,
        JSON.stringify(pitch.assumptions),
        JSON.stringify(pitch.counterevidence),
        pitch.reversibleExperiment,
        pitch.status,
        pitch.linkedDecisionId,
        JSON.stringify(pitch.corroboratingSources),
        pitch.weekKey,
        pitch.createdAt,
      )
    },
    updatePitch(pitch) {
      updatePitchStmt.run(
        pitch.projectName,
        pitch.title,
        pitch.reach,
        pitch.impact,
        pitch.confidence,
        pitch.effort,
        pitch.score,
        pitch.unblocksExistingWork ? 1 : 0,
        JSON.stringify(pitch.assumptions),
        JSON.stringify(pitch.counterevidence),
        pitch.reversibleExperiment,
        pitch.status,
        pitch.linkedDecisionId,
        JSON.stringify(pitch.corroboratingSources),
        pitch.weekKey,
        pitch.pitchId,
      )
    },
    getPitch(pitchId) {
      const row = getPitchStmt.get(pitchId) as PitchRow | undefined
      return row ? mapPitch(row) : null
    },
    getPitchBySignalKey(projectId, normalizedSignalKey) {
      const row = getPitchByKeyStmt.get(projectId, normalizedSignalKey) as PitchRow | undefined
      return row ? mapPitch(row) : null
    },
    listPitches(projectId) {
      const rows = (
        projectId ? listPitchesByProjectStmt.all(projectId) : listPitchesAllStmt.all()
      ) as PitchRow[]
      return rows.map(mapPitch)
    },
    upsertBudget(budget) {
      upsertBudgetStmt.run(
        budget.projectId,
        budget.weekKey,
        budget.openCap,
        budget.weeklyCap,
        budget.spendUsd,
        budget.spendCapUsd,
        budget.tokensUsed,
        budget.tokenCap,
        budget.agentSpendUsd,
        budget.agentSpendCapUsd,
        budget.agentTokensUsed,
        budget.agentTokenCap,
      )
    },
    getBudget(projectId, weekKey) {
      const row = getBudgetStmt.get(projectId, weekKey) as BudgetRow | undefined
      return row ? mapBudget(row) : null
    },
    listBudgets(projectId) {
      const rows = (
        projectId ? listBudgetsByProjectStmt.all(projectId) : listBudgetsAllStmt.all()
      ) as BudgetRow[]
      return rows.map(mapBudget)
    },
    upsertScorecard(scorecard) {
      upsertScorecardStmt.run(
        scorecard.agentId,
        scorecard.projectId,
        scorecard.evaluatedExamples,
        scorecard.usefulFindings,
        scorecard.missedDefects,
        scorecard.falsePositives,
        scorecard.costPerFindingUsd,
      )
    },
    listScorecards(projectId) {
      const rows = (
        projectId ? listScorecardsByProjectStmt.all(projectId) : listScorecardsAllStmt.all()
      ) as ScorecardRow[]
      return rows.map(mapScorecard)
    },
    getIdempotency(key) {
      const row = getIdempStmt.get(key) as IdempotencyRow | undefined
      if (!row) return null
      return {
        idempotencyKey: row.idempotency_key,
        operation: row.operation,
        payloadHash: row.payload_hash,
        responseJson: row.response_json,
        createdAt: row.created_at,
      }
    },
    saveIdempotency(key, operation, payloadHash, response) {
      saveIdempStmt.run(
        key,
        operation,
        payloadHash,
        JSON.stringify(response),
        new Date(clock()).toISOString(),
      )
    },
  }
}
