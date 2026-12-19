// Shared v1 contract for 05 add-team-memory.
// Four-layer memory with 30-day private note expiry, strict scope isolation,
// untrusted external evidence labeling, and code-vs-spec drift reporting.

export type MemoryLayer =
  | 'private_note'
  | 'assignment_handoff'
  | 'project_decision'
  | 'org_lesson'

export type MemoryTrustStatus =
  | 'untrusted_evidence'
  | 'reviewed'
  | 'superseded'
  | 'expired'

export type MemoryKind =
  | 'handoff'
  | 'decision'
  | 'failed_approach'
  | 'open_question'
  | 'lesson'
  | 'note'
  | 'research_evidence'

export type MemorySourceRef = {
  kind: 'spec' | 'code' | 'run' | 'pr' | 'research' | 'owner_review'
  label: string
  uri: string | null
  recordedAt: string
}

export type MemoryRecord = {
  id: string
  layer: MemoryLayer
  kind: MemoryKind
  projectId: string | null // null only for explicitly approved org_lesson
  bindingId: string | null
  assignmentId: string | null
  title: string
  summary: string
  confidence: 'high' | 'medium' | 'low'
  trustStatus: MemoryTrustStatus
  policyWriteBlocked: boolean // true for untrusted external evidence
  sources: MemorySourceRef[]
  verifiedProgress: string[]
  failedOptions: string[]
  openQuestions: string[]
  nextCheck: string | null
  supersedesId: string | null
  supersededById: string | null
  createdAt: string
  expiresAt: string | null // private notes expire after 30 days by default
  reviewedBy: string | null
  reviewedAt: string | null
}

export type DriftConflict = {
  id: string
  projectId: string
  title: string
  summary: string
  observedCodeRef: MemorySourceRef
  approvedSpecRef: MemorySourceRef
  status: 'unresolved' | 'resolved'
  detectedAt: string
}

export type OnboardingReport = {
  projectId: string
  scannedAt: string
  readOnly: true
  architectureSummary: string[]
  dependencies: string[]
  testEntryPoints: string[]
  risks: string[]
  unverifiedInferences: string[]
}

export type RecallBundle = {
  schemaVersion: 1
  projectId: string
  query: string
  generatedAt: string
  privateNotesExcluded: true
  handoffs: MemoryRecord[]
  decisions: MemoryRecord[]
  failedApproaches: MemoryRecord[]
  openQuestions: MemoryRecord[]
  orgLessons: MemoryRecord[]
  driftConflicts: DriftConflict[]
}

export type MemorySnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'live'
  snapshotAt: string
  indexRebuiltAt: string
  projects: Array<{ id: string; name: string }>
  records: MemoryRecord[]
  driftConflicts: DriftConflict[]
  onboardingReports: OnboardingReport[]
}

export type CreateHandoffRequest = {
  projectId: string
  bindingId: string
  assignmentId: string
  title: string
  summary: string
  verifiedProgress: string[]
  failedOptions: string[]
  openQuestions: string[]
  nextCheck: string | null
  sources: MemorySourceRef[]
  idempotencyKey: string
}

export type PromoteMemoryRequest = {
  targetLayer: 'project_decision' | 'org_lesson'
  reviewerSummary: string
  sanitizedForCrossProject: boolean
  idempotencyKey: string
}
