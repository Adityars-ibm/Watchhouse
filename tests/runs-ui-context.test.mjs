import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

/**
 * Load the pure exported context helpers directly from `src/runs/RunDetail.tsx`
 * so tests verify the exact implementation shipped in the drawer.
 */
async function loadContextHelpers() {
  const sourcePath = new URL('../src/runs/RunDetail.tsx', import.meta.url)
  const sourceText = readFileSync(sourcePath, 'utf8')
  const sourceFile = ts.createSourceFile(
    'RunDetail.tsx',
    sourceText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TSX,
  )
  const wanted = new Set([
    'InjectedSkillRef',
    'InjectedContext',
    'isPlainObject',
    'nonEmptyString',
    'nonNegativeInt',
    'parseInjectedSkill',
    'parseInjectedContext',
    'extractInjectedContext',
  ])
  const snippets = []
  for (const stmt of sourceFile.statements) {
    if (
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isFunctionDeclaration(stmt)
    ) {
      const name = stmt.name?.text
      if (name && wanted.has(name)) {
        snippets.push(sourceText.slice(stmt.getStart(sourceFile), stmt.getEnd()))
      }
    }
  }
  assert.equal(snippets.length, wanted.size, 'expected all helper declarations in RunDetail.tsx')
  const transpiled = ts.transpileModule(snippets.join('\n\n'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const encoded = Buffer.from(transpiled.outputText, 'utf8').toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

const { extractInjectedContext, parseInjectedContext } = await loadContextHelpers()

function makeContext(overrides = {}) {
  return {
    profileName: 'Ada',
    role: 'backend',
    preset: 'cautious',
    personalityVersion: 'v2',
    flavourName: 'API Guard',
    flavourVersion: '1.3.0',
    skills: [
      { id: 'safe-sql', version: '2.1.0', title: 'Parameterized SQL queries' },
      { id: 'api-contract', version: '1.0.0', title: 'OpenAPI contract alignment' },
    ],
    projectMemoryCount: 4,
    privateNoteCount: 2,
    ...overrides,
  }
}

test('extractInjectedContext returns valid normalized injectedContext', () => {
  const ctx = makeContext({ extraServerField: 'ignored' })
  const handoffs = [
    {
      idempotencyKey: 'h-1',
      status: 'progress',
      summary: 'Started run',
      createdAt: '2026-12-23T01:00:00Z',
      details: { injectedContext: ctx },
    },
  ]
  assert.deepEqual(extractInjectedContext(handoffs), makeContext())
})

test('extractInjectedContext allows empty skills array and zero memory counts', () => {
  const ctx = makeContext({
    skills: [],
    projectMemoryCount: 0,
    privateNoteCount: -0,
  })
  const result = extractInjectedContext([
    {
      idempotencyKey: 'h-empty',
      status: 'completed',
      summary: 'Done',
      createdAt: '2026-12-23T02:00:00Z',
      details: { injectedContext: ctx },
    },
  ])
  assert.deepEqual(result, {
    ...makeContext({ skills: [], projectMemoryCount: 0, privateNoteCount: 0 }),
  })
  assert.equal(Object.is(result.privateNoteCount, 0), true)
})

test('extractInjectedContext returns null when absent or malformed without throwing', () => {
  for (const input of [
    undefined,
    null,
    'not-an-array',
    {},
    [],
    [null, undefined],
    [{ details: null }],
    [{ details: [] }],
    [{ details: 'str' }],
    [{ details: {} }],
    [{ details: { injectedContext: null } }],
    [{ details: { injectedContext: 'invalid' } }],
    [{ details: { injectedContext: [] } }],
  ]) {
    assert.equal(extractInjectedContext(input), null)
  }

  for (const patch of [
    { profileName: '' },
    { profileName: '   ' },
    { role: 123 },
    { preset: null },
    { personalityVersion: undefined },
    { flavourName: '' },
    { flavourVersion: false },
    { skills: null },
    { skills: 'safe-sql' },
    { skills: [null] },
    { skills: [{ id: 'a', version: '1' }] },
    { skills: [{ id: '', version: '1', title: 'Empty id' }] },
    { skills: [{ id: 'a', version: 1, title: 'Numeric version' }] },
    { skills: [{ id: 'a', version: '1', title: '  ' }] },
    { projectMemoryCount: -1 },
    { projectMemoryCount: 1.5 },
    { projectMemoryCount: Number.NaN },
    { projectMemoryCount: '4' },
    { privateNoteCount: -2 },
    { privateNoteCount: Number.POSITIVE_INFINITY },
    { privateNoteCount: null },
  ]) {
    assert.equal(parseInjectedContext(makeContext(patch)), null, JSON.stringify(patch))
    assert.equal(
      extractInjectedContext([
        {
          createdAt: '2026-12-23T02:00:00Z',
          details: { injectedContext: makeContext(patch) },
        },
      ]),
      null,
      JSON.stringify(patch),
    )
  }
})

test('extractInjectedContext applies latest-wins ordering and skips invalid newer entries', () => {
  const older = makeContext({ profileName: 'Ada-Old', projectMemoryCount: 1 })
  const newer = makeContext({ profileName: 'Ada-New', projectMemoryCount: 5 })

  // Ascending timestamps
  assert.deepEqual(
    extractInjectedContext([
      { createdAt: '2026-12-23T01:00:00Z', details: { injectedContext: older } },
      { createdAt: '2026-12-23T03:00:00Z', details: { injectedContext: newer } },
    ]),
    newer,
  )

  // Descending timestamps
  assert.deepEqual(
    extractInjectedContext([
      { createdAt: '2026-12-23T03:00:00Z', details: { injectedContext: newer } },
      { createdAt: '2026-12-23T01:00:00Z', details: { injectedContext: older } },
    ]),
    newer,
  )

  // Newer entry with absent or malformed injectedContext does not overwrite valid older entry
  assert.deepEqual(
    extractInjectedContext([
      { createdAt: '2026-12-23T01:00:00Z', details: { injectedContext: older } },
      { createdAt: '2026-12-23T02:00:00Z', details: { injectedContext: { profileName: '' } } },
      { createdAt: '2026-12-23T03:00:00Z', details: null },
    ]),
    older,
  )

  // Equal timestamps fall back to later array index
  assert.deepEqual(
    extractInjectedContext([
      { createdAt: '2026-12-23T02:00:00Z', details: { injectedContext: older } },
      { createdAt: '2026-12-23T02:00:00Z', details: { injectedContext: newer } },
    ]),
    newer,
  )

  // Entry with valid timestamp beats entry without timestamp regardless of position
  assert.deepEqual(
    extractInjectedContext([
      { createdAt: '2026-12-23T01:00:00Z', details: { injectedContext: older } },
      { details: { injectedContext: newer } },
    ]),
    older,
  )
  assert.deepEqual(
    extractInjectedContext([
      { details: { injectedContext: older } },
      { createdAt: '2026-12-23T01:00:00Z', details: { injectedContext: newer } },
    ]),
    newer,
  )

  // Both missing timestamps -> later array index wins
  assert.deepEqual(
    extractInjectedContext([
      { details: { injectedContext: older } },
      { details: { injectedContext: newer } },
    ]),
    newer,
  )
})

test('extractInjectedContext falls back to inputSummary.injectedContext when handoffs lack one', () => {
  const fromSummary = makeContext({ profileName: 'Ada-Summary', projectMemoryCount: 3 })
  const fromHandoff = makeContext({ profileName: 'Ada-Handoff', projectMemoryCount: 6 })

  // Empty or absent handoffs -> uses inputSummary.injectedContext
  assert.deepEqual(
    extractInjectedContext([], { injectedContext: fromSummary }),
    fromSummary,
  )
  assert.deepEqual(
    extractInjectedContext(null, { injectedContext: fromSummary }),
    fromSummary,
  )

  // Handoffs with missing or malformed injectedContext -> falls back to inputSummary
  assert.deepEqual(
    extractInjectedContext(
      [
        { createdAt: '2026-12-23T01:00:00Z', details: null },
        { createdAt: '2026-12-23T02:00:00Z', details: { injectedContext: { bad: true } } },
      ],
      { injectedContext: fromSummary },
    ),
    fromSummary,
  )

  // Malformed inputSummary returns null cleanly
  assert.equal(
    extractInjectedContext([], { injectedContext: { profileName: '' } }),
    null,
  )
  assert.equal(extractInjectedContext([], null), null)

  // Valid handoff injectedContext takes precedence over inputSummary
  assert.deepEqual(
    extractInjectedContext(
      [{ createdAt: '2026-12-23T03:00:00Z', details: { injectedContext: fromHandoff } }],
      { injectedContext: fromSummary },
    ),
    fromHandoff,
  )
})
