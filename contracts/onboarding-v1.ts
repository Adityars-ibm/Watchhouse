// Runtime checks shared by the authenticated service and Office.
export function safeText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 2048 &&
    !/[\u0000-\u001f\u007f]|(?:github_pat_|gh[pousr]_|sk-[a-z0-9]{12}|-----BEGIN .*PRIVATE KEY|bearer\s+\S|(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S|https?:\/\/[^/\s]+@)/i.test(
      value,
    )
  )
}
type Check<T> = (v: unknown) => v is T
type Infer<C> = C extends Check<infer T> ? T : never
function shape<T extends Record<string, Check<unknown>>>(
  fields: T,
): Check<{ [K in keyof T]: Infer<T[K]> }> {
  return (v): v is { [K in keyof T]: Infer<T[K]> } =>
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, check]) =>
        Object.hasOwn(v, k) && check((v as Record<string, unknown>)[k]),
    )
}
const list =
  <T>(check: Check<T>) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(check)
const nullable =
  <T>(check: Check<T>) =>
  (v: unknown): v is T | null =>
    v === null || check(v)
const oneOf =
  <T extends string>(...values: T[]) =>
  (v: unknown): v is T =>
    values.includes(v as T)
const version = (v: unknown): v is 1 => v === 1
const number = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
const count = (v: unknown): v is number => number(v) && Number.isSafeInteger(v)
const flag = (v: unknown): v is boolean => typeof v === 'boolean'
const providerId = oneOf('bob', 'dam')
export type RuntimeProvider = Infer<typeof providerId>
const runtime = shape({
  provider: providerId,
  bobAvailable: flag,
  damConfigured: flag,
})
export type RuntimeState = Infer<typeof runtime>
const id = (v: unknown): v is string => safeText(v) && v.trim().length > 0
const repository = shape({
  id,
  name: (v: unknown): v is string => id(v) && /^[\w-]+\/[\w.-]+$/.test(v),
})
const finding = shape({
  id,
  category: oneOf(
    'Architecture',
    'Features',
    'Dependencies',
    'Tests',
    'OpenSpec',
    'Issues',
    'Risk',
    'Assumption',
  ),
  text: id,
  path: safeText,
})
export type Finding = Infer<typeof finding>
const report = shape({
  repository,
  revision: (v: unknown): v is string => id(v) && /^[a-f0-9]{40}$/.test(v),
  scannedAt: (v: unknown): v is string =>
    id(v) && Number.isFinite(Date.parse(v)),
  findings: list(finding),
  gaps: list(id),
})
export type Report = Infer<typeof report>
const decision = shape({
  id,
  status: oneOf('open', 'confirmed', 'corrected'),
  correction: safeText,
  conflictWith: safeText,
})
export type Decision = Infer<typeof decision>
const review = shape({
  report,
  decisions: list(decision),
  reviewedAt: id,
  reviewedBy: id,
})
export type Review = Infer<typeof review>
const meeting = shape({
  blockers: list(id),
  participants: list(id),
  spend: number,
  tokens: count,
  roomId: nullable(id),
})
const project = shape({
  id,
  name: id,
  goal: safeText,
  level: (v: unknown): v is number => count(v) && v <= 4,
  review: nullable(review),
  meeting,
})
export type Home = Infer<typeof project>
export const isPortfolio = shape({
  schemaVersion: version,
  revision: count,
  repositories: list(repository),
  projects: list(project),
  observing: flag,
  runtime,
})
export type Portfolio = Infer<typeof isPortfolio>
export const isRuntime = shape({ schemaVersion: version, runtime })
export const isScan = shape({ schemaVersion: version, draftId: id, report })
export type Scan = Infer<typeof isScan>
export const isPreview = shape({
  schemaVersion: version,
  previewId: id,
  existingId: nullable(id),
})
export const isSaved = shape({ schemaVersion: version, projectId: id })
export const isStarted = shape({ schemaVersion: version, roomId: id })
export const isDiscarded = shape({ schemaVersion: version })
export const isError = shape({ error: id })
export const requests = {
  scan: shape({
    repositoryId: id,
    consent: (v: unknown): v is true => v === true,
  }),
  discard: shape({ draftId: id }),
  preview: shape({
    revision: count,
    draftId: nullable(id),
    projectId: nullable(id),
    name: id,
    goal: safeText,
    decisions: list(decision),
  }),
  confirm: shape({ previewId: id, idempotencyKey: id }),
  meeting: shape({
    projectId: id,
    revision: count,
    goal: id,
    idempotencyKey: id,
    confirmed: (v: unknown): v is true => v === true,
  }),
  runtime: shape({ provider: providerId }),
}
export type PreviewInput = Infer<typeof requests.preview>
export type MeetingInput = Infer<typeof requests.meeting>
