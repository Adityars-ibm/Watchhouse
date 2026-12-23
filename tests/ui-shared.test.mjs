import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  APP_TABS,
  countPendingInboxRequests,
  isAppTab,
  parseNavState,
  serializeNavSearch,
} from '../src/ui/navigation.ts'
import { formatTimestamp } from '../src/ui/time.ts'
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
} from '../src/ui/markdown.ts'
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
  it('defines all 8 primary tabs in order', () => {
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
      ],
    )
    assert.equal(isAppTab('delivery'), true)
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
