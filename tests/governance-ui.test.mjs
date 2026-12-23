import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  evaluationsFixture,
  governanceFixture,
} from '../contracts/governance-fixtures.ts'
import {
  ALL_REGISTRY_ROLES,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_REVIEW_APPROVAL_POLICY,
} from '../contracts/governance-v1.ts'
import {
  APP_TABS,
  isAppTab,
  parseNavState,
  serializeNavSearch,
} from '../src/ui/navigation.ts'
import {
  EMPTY_TIMELINE_FILTERS,
  GOVERNANCE_SUB_TABS,
  computeApplicableWeightSummary,
  defaultWeightSum,
  filterTimelineEntries,
  hasCriticalIncident,
  isEvaluationRecord,
  isEvaluationRubric,
  isLedgerEvent,
  isViewerGrant,
  parseControlsResponse,
  parseEvaluationsResponse,
  parseEventsResponse,
  parseGrantsResponse,
  parseRetentionResponse,
  parseRubricsResponse,
  parseTimelineResponse,
  parseVerificationResponse,
  summarizeGovernanceMetrics,
  validateEvaluationSnapshot,
  validateGovernanceSnapshot,
} from '../src/governance/validation.ts'
import { loadGovernanceFixture } from '../src/governance/preview.ts'

describe('governance UI navigation & shell wiring', () => {
  it('registers governance as the 9th top-level tab with URL round-trip', () => {
    assert.equal(APP_TABS.length, 9)
    assert.deepEqual(APP_TABS[8], { id: 'governance', label: 'Governance' })
    assert.equal(isAppTab('governance'), true)
    assert.deepEqual(parseNavState('?tab=governance&project=atlas'), {
      tab: 'governance',
      projectId: 'atlas',
    })
    assert.equal(
      serializeNavSearch({ tab: 'governance', projectId: 'atlas' }),
      '?tab=governance&project=atlas',
    )
  })

  it('defines all 4 locked internal governance sub-tabs', () => {
    assert.deepEqual(
      GOVERNANCE_SUB_TABS.map((t) => [t.id, t.label]),
      [
        ['timeline', 'Timeline & Audit'],
        ['controls', 'Controls & Exports'],
        ['access', 'Access & Retention'],
        ['evaluations', 'Evaluations & Rubrics'],
      ],
    )
  })

  it('includes compact 9-tab single-row header CSS rules for 1280px width', () => {
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
    assert.match(css, /data-tab-count='9'/)
    assert.match(css, /max-width:\s*1380px/)
    assert.match(css, /min-width:\s*1081px/)
    const header = readFileSync(
      new URL('../src/ui/AppHeader.tsx', import.meta.url),
      'utf8',
    )
    assert.match(header, /data-tab-count=\{APP_TABS\.length\}/)
    const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
    assert.match(main, /case 'governance':/)
    assert.match(main, /<Governance/)
  })
})

describe('governance validation & contract fixture integrity', () => {
  it('validates governance and evaluations fixtures end-to-end', () => {
    const { governance, evaluations } = loadGovernanceFixture('atlas-story')
    assert.equal(validateGovernanceSnapshot(governance, 'fixture'), true)
    assert.equal(validateEvaluationSnapshot(evaluations, 'fixture'), true)
    assert.equal(governance.retention.retentionDays, DEFAULT_RETENTION_DAYS)
    assert.deepEqual(governance.reviewPolicy, DEFAULT_REVIEW_APPROVAL_POLICY)
    assert.equal(defaultWeightSum(), 100)
    assert.equal(evaluations.rubrics.length, ALL_REGISTRY_ROLES.length)
  })

  it('parses tombstoned events and rejects tombstones with non-null payloads', () => {
    const gov = governanceFixture()
    const tombstoned = gov.timeline.find((t) => t.event.isTombstoned)
    assert.ok(tombstoned, 'fixture must include a tombstoned event')
    assert.equal(isLedgerEvent(tombstoned.event), true)
    assert.equal(tombstoned.event.payload, null)
    assert.ok(tombstoned.event.prevHash.length > 0)
    assert.ok(tombstoned.event.eventHash.length > 0)

    const leaked = {
      ...tombstoned.event,
      payload: { secretLeak: 'must-reject' },
    }
    assert.equal(isLedgerEvent(leaked), false)

    const missingTs = {
      ...tombstoned.event,
      tombstonedAt: null,
    }
    assert.equal(isLedgerEvent(missingTs), false)
  })

  it('parses insufficient_evidence evaluations and rejects non-null withheld scores', () => {
    const evals = evaluationsFixture()
    const withheld = evals.evaluations.find(
      (e) => e.status === 'insufficient_evidence',
    )
    assert.ok(withheld, 'fixture must include insufficient_evidence eval')
    assert.equal(isEvaluationRecord(withheld), true)
    assert.equal(withheld.normalizedTotalScore, null)
    assert.ok(withheld.evidenceCoveragePercent < 60)

    assert.equal(
      isEvaluationRecord({ ...withheld, normalizedTotalScore: 72 }),
      false,
    )
  })

  it('parses not_applicable re-normalization (Bob unreported tokens)', () => {
    const evals = evaluationsFixture()
    const bob = evals.evaluations.find((e) =>
      e.agentProfileId.includes('bob'),
    )
    assert.ok(bob, 'fixture must include Bob re-normalized eval')
    assert.equal(isEvaluationRecord(bob), true)
    assert.ok(bob.excludedDimensions.length >= 1)
    assert.equal(bob.excludedDimensions[0].key, 'efficiency')

    const weights = computeApplicableWeightSummary(bob.dimensions)
    assert.equal(weights.baseTotal, 100)
    assert.equal(weights.applicableTotal, 90)
    assert.equal(weights.excludedTotal, 10)
  })

  it('keeps critical governance incidents visible independently of high total scores', () => {
    const evals = evaluationsFixture()
    const incidentEval = evals.evaluations.find((e) => hasCriticalIncident(e))
    assert.ok(incidentEval, 'fixture must include critical incident eval')
    assert.ok((incidentEval.normalizedTotalScore ?? 0) >= 80)
    assert.equal(incidentEval.criticalIncidents[0].severity, 'critical')
  })

  it('validates viewer grants and rejects leaked token or hash fields', () => {
    const gov = governanceFixture()
    assert.equal(gov.grants.filter((g) => g.status === 'active').length, 1)
    assert.equal(gov.grants.filter((g) => g.status === 'revoked').length, 1)
    assert.ok(parseGrantsResponse({ grants: gov.grants }))
    assert.ok(parseGrantsResponse(gov.grants))

    const active = gov.grants.find((g) => g.status === 'active')
    assert.equal(isViewerGrant(active), true)
    assert.equal(isViewerGrant({ ...active, token: 'plaintext' }), false)
    assert.equal(isViewerGrant({ ...active, tokenHash: 'abc123' }), false)
    assert.equal(isViewerGrant({ ...active, scopes: [] }), false)
    assert.equal(
      isViewerGrant({ ...active, status: 'revoked', revokedAt: null }),
      false,
    )
  })

  it('validates envelope parsers and rejects malformed payloads', () => {
    const gov = governanceFixture()
    const evals = evaluationsFixture()

    assert.ok(parseTimelineResponse({ timeline: gov.timeline }))
    assert.ok(parseEventsResponse({ events: gov.timeline.map((t) => t.event) }))
    assert.ok(parseVerificationResponse({ verification: gov.verification }))
    assert.ok(parseControlsResponse({ controls: gov.controls }))
    assert.ok(parseRetentionResponse({ retention: gov.retention }))
    assert.ok(parseRubricsResponse({ rubrics: evals.rubrics }))
    assert.ok(parseEvaluationsResponse({ evaluations: evals.evaluations }))

    // Bad sequence number
    assert.equal(
      parseEventsResponse({
        events: [{ ...gov.timeline[0].event, sequence: 0 }],
      }),
      null,
    )
    // Bad rubric weight sum
    const badRubric = {
      ...evals.rubrics[0],
      dimensions: evals.rubrics[0].dimensions.map((d, i) =>
        i === 0 ? { ...d, weight: d.weight + 5 } : d,
      ),
    }
    assert.equal(isEvaluationRubric(badRubric), false)
    // Forbidden auto-grant / non-owner-only flags
    assert.equal(
      isEvaluationRecord({ ...evals.evaluations[0], autoPermissionGrant: true }),
      false,
    )
    assert.equal(
      isEvaluationRecord({
        ...evals.evaluations[0],
        autoReviewerPromotion: true,
      }),
      false,
    )
    assert.equal(
      isEvaluationRecord({
        ...evals.evaluations[0],
        autoPersonalityRewrite: true,
      }),
      false,
    )
    assert.equal(
      isEvaluationRecord({ ...evals.evaluations[0], visibility: 'public' }),
      false,
    )
    // Negative retention days
    assert.equal(
      parseRetentionResponse({ ...gov.retention, retentionDays: 0 }),
      null,
    )
    // Non-monotonic snapshot timeline
    assert.equal(
      validateGovernanceSnapshot({
        ...gov,
        timeline: [...gov.timeline].reverse(),
      }),
      false,
    )
  })
})

describe('governance timeline filtering & metrics helpers', () => {
  it('filters by search, eventType, source, correlationId, highRiskOnly, and tombstoned toggle', () => {
    const gov = governanceFixture()
    const all = filterTimelineEntries(gov.timeline, EMPTY_TIMELINE_FILTERS)
    assert.equal(all.length, gov.timeline.length)

    const noTombstones = filterTimelineEntries(gov.timeline, {
      ...EMPTY_TIMELINE_FILTERS,
      includeTombstoned: false,
    })
    assert.equal(noTombstones.length, gov.timeline.length - 1)

    const highRisk = filterTimelineEntries(gov.timeline, {
      ...EMPTY_TIMELINE_FILTERS,
      highRiskOnly: true,
    })
    assert.ok(highRisk.length >= 2)
    assert.ok(highRisk.every((e) => e.event.highRisk))

    const byCorr = filterTimelineEntries(gov.timeline, {
      ...EMPTY_TIMELINE_FILTERS,
      correlationId: 'corr-assign-auth-guard-42',
    })
    assert.equal(byCorr.length, 5)

    const bySearch = filterTimelineEntries(gov.timeline, {
      ...EMPTY_TIMELINE_FILTERS,
      search: 'secret_pattern_guard'.replace('_', '.').slice(0, 6),
    })
    assert.ok(bySearch.length >= 1)
  })

  it('computes accurate summary KPI metrics', () => {
    const gov = governanceFixture()
    const evals = evaluationsFixture()
    const metrics = summarizeGovernanceMetrics(
      gov.timeline,
      gov.grants,
      evals.evaluations,
      evals.rubrics,
    )
    assert.equal(metrics.totalEvents, 8)
    assert.equal(metrics.tombstonedCount, 1)
    assert.equal(metrics.activeGrants, 1)
    assert.equal(metrics.revokedGrants, 1)
    assert.equal(metrics.publishedRubrics, 3)
    assert.equal(metrics.draftRubrics, 5)
    assert.equal(metrics.totalEvaluations, 4)
    assert.equal(metrics.insufficientEvalCount, 1)
    assert.equal(metrics.incidentEvalCount, 1)
    assert.equal(metrics.correctedEvalCount, 1)
  })
})

describe('governance UI static safety & completeness', () => {
  it('contains zero dangerouslySetInnerHTML / innerHTML in src/governance/', () => {
    const dir = new URL('../src/governance/', import.meta.url)
    for (const file of readdirSync(dir)) {
      if (!/\.(ts|tsx|css)$/.test(file)) continue
      const content = readFileSync(new URL(file, dir), 'utf8')
      assert.doesNotMatch(content, /dangerouslySetInnerHTML/)
      assert.doesNotMatch(content, /\.innerHTML\s*=/)
    }
  })

  it('includes HelpTip popovers and required Wave A disclosures across sub-tabs', () => {
    const timeline = readFileSync(
      new URL('../src/governance/TimelineAuditTab.tsx', import.meta.url),
      'utf8',
    )
    const controls = readFileSync(
      new URL('../src/governance/ControlsExportsTab.tsx', import.meta.url),
      'utf8',
    )
    const access = readFileSync(
      new URL('../src/governance/AccessRetentionTab.tsx', import.meta.url),
      'utf8',
    )
    const evals = readFileSync(
      new URL('../src/governance/EvaluationsRubricsTab.tsx', import.meta.url),
      'utf8',
    )

    assert.match(timeline, /<HelpTip/)
    assert.match(timeline, /<TechDetails/)
    assert.match(timeline, /Verify chain/)
    assert.match(timeline, /Blind submission masked/)

    assert.match(controls, /BUG-016/)
    assert.match(controls, /Export Markdown/)
    assert.match(controls, /Export HTML/)
    assert.match(controls, /Export PDF/)

    assert.match(access, /shown\s+once/i)
    assert.match(access, /Apply retention/)
    assert.match(access, /<HelpTip/)

    assert.match(evals, /Approve &amp; Publish/)
    assert.match(evals, /Insufficient evidence/)
    assert.match(evals, /Critical governance incident/)
    assert.match(evals, /not_applicable/)
    assert.match(evals, /Owner-only in Wave A/)
  })
})
