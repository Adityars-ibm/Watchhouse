// Shared read model for the first observer milestone. No provider credentials or prompts.
// Spend, control states (paused, cancel_requested, cancelled, reconnecting), server
// capabilities, and the live activity feed are deferred to v2 (04 add-run-control).
export type OfficeSnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'dam'
  snapshotAt: string
  projects: ProjectView[]
}

export type ProjectView =
  | {
      id: string
      name: string
      observedAt: string | null
      status: 'ok' | 'unavailable'
      agents: AgentView[]
    }
  | {
      id: string
      name: string
      observedAt: null
      status: 'forbidden'
      agents: []
    }

export type AgentView = {
  profileId: string
  bindingId: string
  name: string
  role: 'manager' | 'research' | 'architect' | 'backend' | 'ui' | 'qa' | 'security' | 'unknown'
  runs: RunView[]
}

type RunBase = {
  id: string
  task: string | null
  room: 'management' | 'research' | 'design' | 'backend' | 'ui' | 'review' | null
  startedAt: string | null
  lastToolSummary: string | null
}

export type RunView =
  | (RunBase & { state: 'blocked'; blocker: string })
  | (RunBase & { state: 'running' | 'waiting' | 'unknown'; blocker: null })
