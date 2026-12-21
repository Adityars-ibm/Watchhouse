import type {
  DriftConflict,
  MemoryLayer,
  MemoryRecord,
  MemorySnapshot,
  MemorySourceRef,
  OnboardingReport,
  RecallBundle,
} from '../../contracts/memory-v1.ts'
import {
  array,
  bool,
  choice,
  id,
  nullable,
  shape,
  text,
  utc,
} from './shared.ts'

export const layers = {
  assignment_handoff: 'Assignment handoffs',
  project_decision: 'Project decisions',
  org_lesson: 'Organization lessons',
  private_note: 'Private notes',
} satisfies Record<MemoryLayer, string>

const source = shape<MemorySourceRef>({
  kind: choice('spec', 'code', 'run', 'pr', 'research', 'owner_review'),
  label: text,
  uri: nullable(text),
  recordedAt: utc,
})
const driftShape = shape<DriftConflict>({
  id,
  projectId: id,
  title: text,
  summary: text,
  observedCodeRef: source,
  approvedSpecRef: source,
  status: choice('resolved', 'unresolved'),
  detectedAt: utc,
})
function drift(v: unknown): v is DriftConflict {
  return (
    driftShape(v) &&
    v.observedCodeRef.kind === 'code' &&
    v.approvedSpecRef.kind === 'spec'
  )
}
const report = shape<OnboardingReport>({
  projectId: id,
  scannedAt: utc,
  readOnly: choice(true),
  architectureSummary: array(text),
  dependencies: array(text),
  testEntryPoints: array(text),
  risks: array(text),
  unverifiedInferences: array(text),
})
const recordShape = shape<MemoryRecord>({
  id,
  layer: choice(...Object.keys(layers)),
  kind: choice(
    'handoff',
    'decision',
    'failed_approach',
    'open_question',
    'lesson',
    'note',
    'research_evidence',
  ),
  projectId: nullable(id),
  bindingId: nullable(id),
  assignmentId: nullable(id),
  title: text,
  summary: text,
  confidence: choice('high', 'medium', 'low'),
  trustStatus: choice(
    'untrusted_evidence',
    'reviewed',
    'superseded',
    'expired',
  ),
  policyWriteBlocked: bool,
  sources: array(source),
  verifiedProgress: array(text),
  failedOptions: array(text),
  openQuestions: array(text),
  nextCheck: nullable(text),
  supersedesId: nullable(id),
  supersededById: nullable(id),
  createdAt: utc,
  expiresAt: nullable(utc),
  reviewedBy: nullable(text),
  reviewedAt: nullable(utc),
})

function validRecord(v: unknown): v is MemoryRecord {
  if (!recordShape(v)) return false
  if (v.trustStatus === 'untrusted_evidence' && !v.policyWriteBlocked)
    return false
  if (v.layer === 'org_lesson')
    return (
      v.projectId === null &&
      v.kind === 'lesson' &&
      !!v.reviewedBy &&
      !!v.reviewedAt &&
      (v.trustStatus === 'reviewed' || v.trustStatus === 'superseded')
    )
  return v.projectId !== null
}

export function isMemoryRecord(v: unknown): v is MemoryRecord {
  return validRecord(v)
}

const snapshot = shape<MemorySnapshot>({
  schemaVersion: choice(1),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  indexRebuiltAt: utc,
  projects: array(
    shape<MemorySnapshot['projects'][number]>({ id, name: text }),
  ),
  records: array(validRecord),
  driftConflicts: array(drift),
  onboardingReports: array(report),
})

export function isMemorySnapshot(
  v: unknown,
  expectedSource?: MemorySnapshot['source'],
): v is MemorySnapshot {
  if (!snapshot(v) || (expectedSource && v.source !== expectedSource))
    return false
  const projects = new Set(v.projects.map((p) => p.id))
  return (
    projects.size === v.projects.length &&
    new Set(v.records.map((r) => r.id)).size === v.records.length &&
    v.records.every((r) => r.projectId === null || projects.has(r.projectId)) &&
    v.driftConflicts.every((d) => projects.has(d.projectId)) &&
    v.onboardingReports.every((r) => projects.has(r.projectId))
  )
}

const day = 86_400_000
export function expiresAtMs(r: MemoryRecord) {
  if (r.expiresAt !== null) return Date.parse(r.expiresAt)
  return r.layer === 'private_note'
    ? Date.parse(r.createdAt) + 30 * day
    : Infinity
}
export function expiryLabel(r: MemoryRecord, nowMs: number) {
  const ms = expiresAtMs(r) - nowMs
  if (ms <= 0) return 'Expired'
  if (ms < 60_000) return 'Expires in under a minute'
  for (const [interval, unit] of [
    [day, 'day'],
    [3600000, 'hour'],
    [60000, 'minute'],
  ] as const) {
    if (ms >= interval) {
      const n = Math.ceil(ms / interval)
      return 'Expires in ' + n + ' ' + unit + (n === 1 ? '' : 's')
    }
  }
}

function visible(r: MemoryRecord, projectId: string, nowMs: number) {
  return (
    (r.projectId === projectId || r.layer === 'org_lesson') &&
    r.trustStatus !== 'expired' &&
    expiresAtMs(r) > nowMs
  )
}
export function filteredSnapshot(
  snapshot: MemorySnapshot,
  projectId: string,
  query: string,
  nowMs = Date.parse(snapshot.snapshotAt),
  bindingId?: string,
): MemorySnapshot {
  const projects = snapshot.projects.filter((p) => p.id === projectId)
  if (!projects.length) throw new Error('Project unavailable.')
  const needle = query.trim().toLowerCase()
  const binding = bindingId?.trim() ?? ''
  const matches = (...values: (string | null)[]) =>
    values.some((v) => v?.toLowerCase().includes(needle))
  return {
    ...snapshot,
    projects,
    records: snapshot.records.filter(
      (r) =>
        visible(r, projectId, nowMs) &&
        (!binding || r.bindingId === binding) &&
        matches(
          r.title,
          r.summary,
          r.nextCheck,
          ...r.verifiedProgress,
          ...r.failedOptions,
          ...r.openQuestions,
          ...r.sources.map((s) => s.label),
        ),
    ),
    driftConflicts: snapshot.driftConflicts.filter(
      (d) =>
        d.projectId === projectId &&
        matches(
          d.title,
          d.summary,
          d.observedCodeRef.label,
          d.approvedSpecRef.label,
        ),
    ),
    onboardingReports: snapshot.onboardingReports.filter(
      (r) => r.projectId === projectId,
    ),
  }
}

function transferable(r: MemoryRecord) {
  return (
    r.layer !== 'private_note' &&
    (r.trustStatus === 'reviewed' || r.trustStatus === 'superseded')
  )
}

// Used only for preview and the loopback mock. Live recall always comes from the server.
export function buildRecall(
  snapshot: MemorySnapshot,
  projectId: string,
  query: string,
): RecallBundle {
  const scoped = filteredSnapshot(snapshot, projectId, query)
  const records = scoped.records.filter(transferable)
  return {
    schemaVersion: 1,
    projectId,
    query,
    generatedAt: scoped.snapshotAt,
    privateNotesExcluded: true,
    handoffs: records.filter((r) => r.kind === 'handoff'),
    decisions: records.filter((r) => r.kind === 'decision'),
    failedApproaches: records.filter(
      (r) => r.kind === 'failed_approach' || r.failedOptions.length > 0,
    ),
    openQuestions: records.filter(
      (r) => r.kind === 'open_question' || r.openQuestions.length > 0,
    ),
    orgLessons: records.filter((r) => r.layer === 'org_lesson'),
    driftConflicts: scoped.driftConflicts.filter(
      (d) => d.status === 'unresolved',
    ),
  }
}

const bundle = shape<RecallBundle>({
  schemaVersion: choice(1),
  projectId: id,
  query: (v) => typeof v === 'string',
  generatedAt: utc,
  privateNotesExcluded: choice(true),
  handoffs: array(validRecord),
  decisions: array(validRecord),
  failedApproaches: array(validRecord),
  openQuestions: array(validRecord),
  orgLessons: array(validRecord),
  driftConflicts: array(drift),
})

function allRecords(b: RecallBundle) {
  return [
    ...b.handoffs,
    ...b.decisions,
    ...b.failedApproaches,
    ...b.openQuestions,
    ...b.orgLessons,
  ]
}
export function isRecallBundle(
  v: unknown,
  projectId: string,
  query: string,
): v is RecallBundle {
  return (
    bundle(v) &&
    v.projectId === projectId &&
    v.query === query &&
    allRecords(v).every(
      (r) =>
        transferable(r) && visible(r, projectId, Date.parse(v.generatedAt)),
    ) &&
    v.driftConflicts.every(
      (d) => d.projectId === projectId && d.status === 'unresolved',
    )
  )
}

// One handoff can also appear under failed approaches and open questions.
export function recallRecords(b: RecallBundle) {
  return [...new Map(allRecords(b).map((r) => [r.id, r])).values()]
}
