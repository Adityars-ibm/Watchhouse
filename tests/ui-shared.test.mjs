import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  APP_TABS,
  countPendingInboxRequests,
  formatNavBadgeCount,
  isAppTab,
  parseNavState,
  serializeNavSearch,
} from '../src/ui/navigation.ts'
import { computeNavAttention } from '../server/nav-attention.ts'
import { formatTimestamp } from '../src/ui/time.ts'
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
} from '../src/ui/markdown.ts'
import {
  normalizeNoteMarkdown,
  sanitizeNoteHtmlToMarkdown,
} from '../src/ui/format.ts'
import {
  describeGoalActivity,
  evaluateAutoRunStatus,
  isGoalTerminal,
} from '../src/onboarding/client.ts'
import {
  DEV_FIXTURES_STORAGE_KEY,
  fixturesEnabled,
  formatAuthError,
  formatSetupError,
  formatSignOutNotice,
  notifyAuthStatus,
  subscribeAuthStatus,
} from '../src/ui/auth.ts'

describe('ui/navigation URL query helpers', () => {
  it('defines all 9 primary tabs in order', () => {
    assert.deepEqual(
      APP_TABS.map((t) => [t.id, t.label]),
      [
        ['office', 'Office'],
        ['registry', 'Registry'],
        ['runs', 'Runs'],
        ['memory', 'Memory'],
        ['inbox', 'Needs You'],
        ['rooms', 'Rooms'],
        ['delivery', 'Delivery'],
        ['research', 'Research'],
        ['governance', 'Governance'],
      ],
    )
    assert.equal(isAppTab('delivery'), true)
    assert.equal(isAppTab('governance'), true)
    assert.equal(isAppTab('unknown'), false)
    assert.equal(isAppTab(null), false)
  })

  it('parses tab and project safely from query strings', () => {
    assert.deepEqual(parseNavState(''), { tab: 'office', projectId: '' })
    assert.deepEqual(parseNavState('?tab=memory&project=proj-alpha'), {
      tab: 'memory',
      projectId: 'proj-alpha',
    })
    assert.deepEqual(parseNavState('tab=inbox&project=%20proj-1%20'), {
      tab: 'inbox',
      projectId: 'proj-1',
    })
    assert.deepEqual(parseNavState('?tab=bogus&project='), {
      tab: 'office',
      projectId: '',
    })
    assert.deepEqual(parseNavState(`?tab=runs&project=${'x'.repeat(250)}`), {
      tab: 'runs',
      projectId: '',
    })
  })

  it('serializes and round-trips nav state while preserving unrelated params', () => {
    assert.equal(serializeNavSearch({ tab: 'office', projectId: '' }), '')
    assert.equal(
      serializeNavSearch({ tab: 'office', projectId: 'proj-1' }),
      '?project=proj-1',
    )
    assert.equal(
      serializeNavSearch({ tab: 'delivery', projectId: 'proj-1' }),
      '?tab=delivery&project=proj-1',
    )
    assert.equal(
      serializeNavSearch(
        { tab: 'office', projectId: '' },
        '?tab=delivery&project=proj-1&foo=bar',
      ),
      '?foo=bar',
    )

    for (const tab of APP_TABS) {
      const state = { tab: tab.id, projectId: 'watchhouse-core' }
      const search = serializeNavSearch(state)
      assert.deepEqual(parseNavState(search), state)
    }
  })

  it('counts only non-closed inbox requests for the Needs You badge', () => {
    assert.equal(countPendingInboxRequests(null), 0)
    assert.equal(countPendingInboxRequests([]), 0)
    assert.equal(
      countPendingInboxRequests([
        { status: 'waiting_owner' },
        { status: 'verification_pending' },
        { status: 'verification_failed' },
        { status: 'expired_parked' },
        { status: 'resolved' },
        { status: 'proceeded_reversible' },
      ]),
      4,
    )
  })
})

describe('ui/time formatTimestamp', () => {
  it('formats ISO strings, numbers, and Dates with explicit UTC label', () => {
    const iso = '2026-12-22T21:23:00.000Z'
    const fromIso = formatTimestamp(iso)
    assert.equal(fromIso.valid, true)
    assert.equal(fromIso.iso, iso)
    assert.equal(fromIso.timeZoneLabel, 'UTC')
    assert.match(fromIso.label, /22 Dec 2026/)
    assert.match(fromIso.label, /21:23/)
    assert.match(fromIso.label, /UTC$/)

    const fromMs = formatTimestamp(Date.parse(iso))
    assert.equal(fromMs.label, fromIso.label)
    assert.equal(fromMs.iso, iso)

    const fromDate = formatTimestamp(new Date(iso))
    assert.equal(fromDate.label, fromIso.label)
  })

  it('supports local offset and IANA timezones with explicit labels', () => {
    const iso = '2026-12-22T21:23:00.000Z'
    const local = formatTimestamp(iso, { timeZone: 'local' })
    assert.equal(local.valid, true)
    assert.equal(local.iso, iso)
    assert.match(local.timeZoneLabel, /^UTC([+-]\d{2}:\d{2})?$/)
    assert.ok(local.label.endsWith(local.timeZoneLabel))

    const ny = formatTimestamp(iso, { timeZone: 'America/New_York' })
    assert.equal(ny.valid, true)
    assert.equal(ny.iso, iso)
    assert.match(ny.timeZoneLabel, /EST|GMT-5/)
    assert.ok(ny.label.includes(ny.timeZoneLabel))

    const badTz = formatTimestamp(iso, { timeZone: 'Invalid/Zone_Name' })
    assert.equal(badTz.valid, true)
    assert.equal(badTz.timeZoneLabel, 'UTC')
  })

  it('falls back gracefully for null, undefined, empty, and invalid values', () => {
    for (const bad of [null, undefined, '', '   ', 'not-a-date', Number.NaN]) {
      const result = formatTimestamp(bad)
      assert.equal(result.valid, false)
      assert.equal(result.iso, '')
      assert.equal(result.label, '—')
    }
    assert.equal(
      formatTimestamp('bad', { fallback: 'Unknown time' }).label,
      'Unknown time',
    )
  })
})

describe('ui/markdown safe parsing helpers', () => {
  it('parses headings, lists, paragraphs, and fenced code blocks', () => {
    const md = [
      '# Title',
      '## Subtitle with **bold**',
      '### Section `code`',
      '#### Minor heading',
      '',
      'A paragraph with **strong text** and `inline`.',
      'Wrapped second line.',
      '',
      '- Bullet one',
      '* Bullet **two**',
      '+ Bullet `three`',
      '',
      '1. First item',
      '2. Second item',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '```',
      'unclosed fence',
    ].join('\n')

    const blocks = parseMarkdownBlocks(md)
    assert.equal(blocks.length, 9)
    assert.deepEqual(blocks[0], {
      type: 'heading',
      level: 1,
      children: [{ type: 'text', value: 'Title' }],
    })
    assert.deepEqual(blocks[1], {
      type: 'heading',
      level: 2,
      children: [
        { type: 'text', value: 'Subtitle with ' },
        { type: 'bold', value: 'bold' },
      ],
    })
    assert.deepEqual(blocks[2], {
      type: 'heading',
      level: 3,
      children: [
        { type: 'text', value: 'Section ' },
        { type: 'code', value: 'code' },
      ],
    })
    assert.deepEqual(blocks[3], {
      type: 'heading',
      level: 4,
      children: [{ type: 'text', value: 'Minor heading' }],
    })
    assert.deepEqual(blocks[4], {
      type: 'paragraph',
      children: [
        { type: 'text', value: 'A paragraph with ' },
        { type: 'bold', value: 'strong text' },
        { type: 'text', value: ' and ' },
        { type: 'code', value: 'inline' },
        { type: 'text', value: '. Wrapped second line.' },
      ],
    })
    assert.equal(blocks[5].type, 'ul')
    assert.equal(blocks[5].items.length, 3)
    assert.equal(blocks[6].type, 'ol')
    assert.equal(blocks[6].items.length, 2)
    assert.deepEqual(blocks[7], {
      type: 'code',
      language: 'ts',
      value: 'const x = 1',
    })
    assert.deepEqual(blocks[8], {
      type: 'code',
      language: '',
      value: 'unclosed fence',
    })
  })

  it('keeps HTML/script payloads as plain text and preserves ** inside code spans', () => {
    const inline = parseInlineMarkdown(
      '<script>alert(1)</script> `**not bold**` **bold**',
    )
    assert.deepEqual(inline, [
      { type: 'text', value: '<script>alert(1)</script> ' },
      { type: 'code', value: '**not bold**' },
      { type: 'text', value: ' ' },
      { type: 'bold', value: 'bold' },
    ])
  })
})

describe('ui/format note HTML/Markdown normalization', () => {
  it('demotes HTML and Markdown h1/h2 headings to h3 and keeps h3/h4 intact', () => {
    assert.equal(sanitizeNoteHtmlToMarkdown('<h1>Title</h1>'), '### Title')
    assert.equal(sanitizeNoteHtmlToMarkdown('<h2>Subtitle</h2>'), '### Subtitle')
    assert.equal(sanitizeNoteHtmlToMarkdown('<h4>Minor</h4>'), '#### Minor')
    assert.equal(sanitizeNoteHtmlToMarkdown('# Title'), '### Title')
    assert.equal(sanitizeNoteHtmlToMarkdown('## Section'), '### Section')
    assert.equal(sanitizeNoteHtmlToMarkdown('### Sub'), '### Sub')
    assert.equal(sanitizeNoteHtmlToMarkdown('#### Detail'), '#### Detail')
    assert.equal(normalizeNoteMarkdown('##### Deep'), '#### Deep')
    assert.equal(sanitizeNoteHtmlToMarkdown('x < 5 and y > 2'), 'x < 5 and y > 2')
    assert.equal(
      sanitizeNoteHtmlToMarkdown('<script>alert(1)</script><h1><b>Safe</b> Heading</h1>'),
      '### **Safe** Heading',
    )

    const blocks = parseMarkdownBlocks(sanitizeNoteHtmlToMarkdown('# Title\n\n<h2>Sub</h2>'))
    assert.ok(blocks.every((b) => b.type !== 'heading' || b.level >= 3))
  })

  it('splits flattened inline headings and renders collapsed tables cleanly without raw separator rows', () => {
    const raw =
      '# Threat model ## 1. Ranked threats and recommended mitigations | # | Threat | Severity | Mitigation | | --- | --- | --- | --- | | 1 | Prompt injection | High | Sanitize inputs | | 2 | Secret leak | High | Redact tokens |'
    const normalized = sanitizeNoteHtmlToMarkdown(raw)
    assert.doesNotMatch(normalized, /\|\s*---\s*\|/)
    assert.match(normalized, /^### Threat model\n\n### 1\. Ranked threats and recommended mitigations/m)
    assert.match(normalized, /\*\*# · Threat · Severity · Mitigation\*\*/)
    assert.match(normalized, /^- 1 · Prompt injection · High · Sanitize inputs$/m)
    assert.match(normalized, /^- 2 · Secret leak · High · Redact tokens$/m)

    const blocks = parseMarkdownBlocks(normalized)
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['heading', 'heading', 'paragraph', 'ul'],
    )
    assert.equal(blocks[0].level, 3)
    assert.equal(blocks[1].level, 3)
    assert.equal(blocks[3].items.length, 2)
  })

  it('handles truncated table separator/data rows and protects code spans/fences', () => {
    const truncated =
      '## 1. Threats | # | Threat | Mitigation | | --- | --- | --- | | 1 | XSS | Escape HTML'
    const out = sanitizeNoteHtmlToMarkdown(truncated)
    assert.doesNotMatch(out, /---/)
    assert.match(out, /^### 1\. Threats$/m)
    assert.match(out, /^- 1 · XSS · Escape HTML$/m)

    const codeNote =
      'See `## not a heading` and `a | | b` in:\n```md\n# Keep me\n| a | b |\n| --- | --- |\n```'
    assert.equal(sanitizeNoteHtmlToMarkdown(codeNote), codeNote)

    const headerWithCode =
      '| `id` | Name | | --- | --- | | 1 | Watchhouse |'
    const headerOut = sanitizeNoteHtmlToMarkdown(headerWithCode)
    assert.equal(headerOut, '`id` · Name\n\n- 1 · Watchhouse')
    assert.deepEqual(parseMarkdownBlocks(headerOut)[0], {
      type: 'paragraph',
      children: [
        { type: 'code', value: 'id' },
        { type: 'text', value: ' · Name' },
      ],
    })
  })
})

describe('ui/auth plain operator copy & safety invariants', () => {
  it('returns plain operator-friendly error and sign-out messages without HttpOnly jargon', () => {
    for (const status of [401, 403, 500, null]) {
      const msg = formatAuthError(status)
      assert.ok(msg.length > 0)
      assert.doesNotMatch(msg, /httponly/i)
    }
    for (const status of [200, 204, 404, 405, 500, null]) {
      const msg = formatSignOutNotice(status)
      assert.ok(msg.length > 0)
      assert.doesNotMatch(msg, /httponly/i)
    }
    for (const status of [403, 409, 500, null]) {
      const msg = formatSetupError(status)
      assert.ok(msg.length > 0)
      assert.doesNotMatch(msg, /httponly/i)
    }
    const ownerAuthSource = readFileSync(
      new URL('../src/ui/OwnerAuth.tsx', import.meta.url),
      'utf8',
    )
    assert.doesNotMatch(ownerAuthSource, /WATCHHOUSE_OWNER_SECRET/)
    assert.doesNotMatch(ownerAuthSource, /\.env\b/)
  })

  it('contains zero dangerouslySetInnerHTML or HttpOnly jargon in src/ui/', () => {
    const uiDir = new URL('../src/ui/', import.meta.url)
    for (const file of readdirSync(uiDir)) {
      if (!/\.(ts|tsx|css)$/.test(file)) continue
      const content = readFileSync(new URL(file, uiDir), 'utf8')
      assert.doesNotMatch(content, /dangerouslySetInnerHTML/)
      assert.doesNotMatch(content, /httponly/i)
    }
  })

  it('notifies auth status subscribers and supports unsubscribing', () => {
    const events = []
    const unsub = subscribeAuthStatus((status) => events.push(status))
    notifyAuthStatus('signed_in')
    notifyAuthStatus('signed_out')
    unsub()
    notifyAuthStatus('signed_in')
    assert.deepEqual(events, ['signed_in', 'signed_out'])
  })

  it('gates fixture preview mode behind dev, query param, or localStorage flag', () => {
    const makeStorage = (value) => ({
      getItem: (key) => (key === DEV_FIXTURES_STORAGE_KEY ? value : null),
    })

    assert.equal(fixturesEnabled(), false)
    assert.equal(
      fixturesEnabled({ dev: false, search: '', storage: makeStorage(null) }),
      false,
    )
    assert.equal(
      fixturesEnabled({ dev: true, search: '', storage: makeStorage(null) }),
      true,
    )
    assert.equal(
      fixturesEnabled({
        dev: false,
        search: '?tab=office&fixtures=1',
        storage: makeStorage(null),
      }),
      true,
    )
    assert.equal(
      fixturesEnabled({
        dev: false,
        search: '?fixtures=0',
        storage: makeStorage(null),
      }),
      false,
    )
    assert.equal(
      fixturesEnabled({
        dev: false,
        search: '',
        storage: makeStorage('1'),
      }),
      true,
    )
    assert.equal(
      fixturesEnabled({
        dev: false,
        search: '',
        storage: {
          getItem() {
            throw new Error('storage blocked')
          },
        },
      }),
      false,
    )
  })
})

describe('nav attention counts and formatting', () => {
  it('formats nav badge counts and caps at 99+', () => {
    assert.equal(formatNavBadgeCount(0), '')
    assert.equal(formatNavBadgeCount(-3), '')
    assert.equal(formatNavBadgeCount(1), '1')
    assert.equal(formatNavBadgeCount(12), '12')
    assert.equal(formatNavBadgeCount(99), '99')
    assert.equal(formatNavBadgeCount(100), '99+')
  })

  it('computes per-tab attention counts scoped by projectId', () => {
    const res = computeNavAttention({
      projectId: 'p1',
      managerGoals: [
        { projectId: 'p1', status: 'paused' },
        { projectId: 'p2', status: 'failed' },
      ],
      blockedAgentsCount: 1,
      pendingApprovalsCount: 2,
      registry: {
        bindings: [
          { projectId: 'p1', status: 'blocked_isolation', reviewMode: 'active' },
          { projectId: 'p1', status: 'active', reviewMode: 'shadow' },
          { projectId: 'p1', status: 'retired', reviewMode: 'shadow' },
          { projectId: 'p2', status: 'blocked_isolation', reviewMode: 'active' },
        ],
      },
      runs: {
        runs: [
          { projectId: 'p1', state: 'failed', requiresReconciliation: false },
          { projectId: 'p1', state: 'completed', requiresReconciliation: true },
          { projectId: 'p1', state: 'completed', requiresReconciliation: false },
          { projectId: 'p2', state: 'blocked', requiresReconciliation: false },
        ],
      },
      memory: {
        driftConflicts: [
          { projectId: 'p1', status: 'unresolved' },
          { projectId: 'p1', status: 'resolved' },
        ],
        records: [
          { projectId: 'p1', trustStatus: 'untrusted_evidence', layer: 'project_decision' },
          { projectId: 'p1', trustStatus: 'untrusted_evidence', layer: 'private_note' },
        ],
      },
      inbox: {
        requests: [
          { projectId: 'p1', status: 'pending' },
          { projectId: 'p1', status: 'resolved' },
          { projectId: 'p2', status: 'pending' },
        ],
      },
      rooms: {
        rooms: [
          { projectId: 'p1', decision: null, requiresReDemo: false, specAmendmentRequested: false, implementationPausedForSpec: false },
          { projectId: 'p1', decision: { outcome: 'accept' }, requiresReDemo: true, specAmendmentRequested: false, implementationPausedForSpec: false },
          { projectId: 'p1', decision: { outcome: 'accept' }, requiresReDemo: false, specAmendmentRequested: false, implementationPausedForSpec: false },
        ],
      },
      delivery: {
        candidates: [
          { projectId: 'p1', mergeQueueStatus: 'blocked' },
          { projectId: 'p1', mergeQueueStatus: 'merged' },
          { projectId: 'p1', mergeQueueStatus: 'rejected' },
        ],
        traces: [
          { projectId: 'p1', specApproved: true, implementationPrsMerged: 1, implementationPrsTotal: 1, archivedOnce: false, stage: 'merge_queue' },
          { projectId: 'p1', specApproved: true, implementationPrsMerged: 1, implementationPrsTotal: 1, archivedOnce: true, stage: 'archived' },
        ],
      },
      research: {
        pitches: [
          { projectId: 'p1', status: 'shortlisted' },
          { projectId: 'p1', status: 'reconsideration' },
          { projectId: 'p1', status: 'declined' },
        ],
      },
      governance: [
        {
          controls: [
            { status: 'pending', verificationStatus: 'pending' },
            { status: 'applied', verificationStatus: 'failed' },
          ],
          verification: { valid: false },
        },
      ],
      disputedEvaluationsCount: 1,
    })

    assert.deepEqual(res.counts, {
      office: 4,
      registry: 2,
      runs: 2,
      memory: 2,
      inbox: 1,
      rooms: 2,
      delivery: 2,
      research: 2,
      governance: 4,
    })
    assert.deepEqual(res.inboxByProject, { p1: 1, p2: 1 })
  })
})

describe('onboarding/client manager auto-run and status helpers', () => {
  const basePolicy = {
    mode: 'Continuous',
    rules: [],
    maxCycles: 3,
    cooldownMinutes: 15,
    dailyAt: '09:00',
    timezone: 'UTC',
    spend: 5,
    tokens: 4000,
    autoAdvance: true,
  }

  it('marks L4 auto-run active when autonomy=4, Goal-driven/Continuous, autoAdvance!=false, non-high risk, positive budget', () => {
    for (const mode of ['Goal-driven', 'Continuous']) {
      const res = evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: { ...basePolicy, mode },
        frozen: false,
        githubConfigured: true,
      })
      assert.equal(res.active, true)
      assert.equal(res.tone, 'active')
      assert.match(res.pill, /L4 auto-run active/)
    }

    const noGh = evaluateAutoRunStatus({
      autonomyLevel: 4,
      riskTier: 'medium',
      policy: { ...basePolicy, autoAdvance: undefined },
      frozen: false,
      githubConfigured: false,
    })
    assert.equal(noGh.active, true)
    assert.match(noGh.detail, /No GitHub token/)
  })

  it('reports the single blocking setting holding back L4 auto-run', () => {
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: basePolicy,
        frozen: true,
      }).blocker,
      'frozen',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 2,
        riskTier: 'low',
        policy: basePolicy,
      }).blocker,
      'autonomy',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: { ...basePolicy, mode: 'Manual' },
      }).blocker,
      'mode',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: { ...basePolicy, autoAdvance: false },
      }).blocker,
      'autoAdvance',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'high',
        policy: basePolicy,
      }).blocker,
      'riskTier',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: { ...basePolicy, spend: 0 },
      }).blocker,
      'budget',
    )
    assert.equal(
      evaluateAutoRunStatus({
        autonomyLevel: 4,
        riskTier: 'low',
        policy: { ...basePolicy, tokens: 0 },
      }).blocker,
      'budget',
    )
  })

  it('describes plain-English goal status and terminal checks accurately', () => {
    assert.equal(isGoalTerminal(undefined), true)
    assert.equal(isGoalTerminal('completed'), true)
    assert.equal(isGoalTerminal('failed'), true)
    assert.equal(isGoalTerminal('cancelled'), true)
    assert.equal(isGoalTerminal('active'), false)
    assert.equal(isGoalTerminal('paused'), false)

    assert.equal(
      describeGoalActivity({
        goal: undefined,
        frozen: false,
        isRetrying: false,
        retryingStep: '',
        queueLength: 0,
      }).title,
      'Idle and ready',
    )
    assert.match(
      describeGoalActivity({
        goal: undefined,
        frozen: false,
        isRetrying: false,
        retryingStep: '',
        queueLength: 2,
      }).title,
      /2 goals waiting in queue/,
    )
    assert.equal(
      describeGoalActivity({
        goal: undefined,
        frozen: true,
        isRetrying: false,
        retryingStep: '',
        queueLength: 2,
      }).tone,
      'paused',
    )
  })
})
