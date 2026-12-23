import { useEffect, useId, useRef, useState } from 'react'
import { FolderGit2, Lock, RefreshCw, ShieldCheck } from 'lucide-react'
import type { Home } from '../../contracts/onboarding-v1.ts'
import { Timestamp } from '../ui/Timestamp.tsx'

export type WorkspaceStatus = 'not_cloned' | 'cloned' | 'bootstrapping' | 'ready' | 'failed'
export type SandboxMode = 'seatbelt' | 'stripped_env'

export type WorkspaceInfo = {
  projectId: string
  repoFullName: string | null
  clonePath: string | null
  status: WorkspaceStatus
  detectedStack: string | null
  proposedSetupCmd: string | null
  approvedSetupCmd: string | null
  testCmd: string | null
  baseEnvPath: string | null
  baseEnvReadonly: boolean
  sandboxMode: SandboxMode
  conventionsSummary: string | null
  worktreeCount: number
  lastError: string | null
  lastLog: string | null
  updatedAt: string | null
}

type WorkspaceResponse = {
  schemaVersion: 1
  workspace: WorkspaceInfo
}

const VALID_STATUSES: readonly WorkspaceStatus[] = [
  'not_cloned',
  'cloned',
  'bootstrapping',
  'ready',
  'failed',
]

const VALID_SANDBOX_MODES: readonly SandboxMode[] = ['seatbelt', 'stripped_env']

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isWorkspaceInfo(value: unknown): value is WorkspaceInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.projectId === 'string' &&
    isNullableString(record.repoFullName) &&
    isNullableString(record.clonePath) &&
    typeof record.status === 'string' &&
    VALID_STATUSES.includes(record.status as WorkspaceStatus) &&
    isNullableString(record.detectedStack) &&
    isNullableString(record.proposedSetupCmd) &&
    isNullableString(record.approvedSetupCmd) &&
    isNullableString(record.testCmd) &&
    isNullableString(record.baseEnvPath) &&
    typeof record.baseEnvReadonly === 'boolean' &&
    typeof record.sandboxMode === 'string' &&
    VALID_SANDBOX_MODES.includes(record.sandboxMode as SandboxMode) &&
    isNullableString(record.conventionsSummary) &&
    typeof record.worktreeCount === 'number' &&
    Number.isFinite(record.worktreeCount) &&
    record.worktreeCount >= 0 &&
    isNullableString(record.lastError) &&
    isNullableString(record.lastLog) &&
    isNullableString(record.updatedAt)
  )
}

function isWorkspaceResponse(value: unknown): value is WorkspaceResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record.schemaVersion === 1 && isWorkspaceInfo(record.workspace)
}

function sanitizeLog(raw: string): string {
  return raw
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

function getStatusMeta(workspace: WorkspaceInfo): { label: string; tone: string } {
  switch (workspace.status) {
    case 'not_cloned':
      return { label: 'Not cloned', tone: 'is-muted' }
    case 'cloned':
      return { label: 'Cloned · Needs approval', tone: 'is-warn' }
    case 'bootstrapping':
      return { label: 'Bootstrapping', tone: 'is-active' }
    case 'ready':
      return {
        label: workspace.baseEnvReadonly ? 'Ready · Read-only base env' : 'Ready',
        tone: 'is-ready',
      }
    case 'failed':
      return { label: 'Failed', tone: 'is-error' }
  }
}

function InlineSpinner() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
      className="wh-workspace-spinner"
    >
      <circle cx="12" cy="12" r="9" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9">
        <animateTransform
          attributeName="transform"
          type="rotate"
          from="0 12 12"
          to="360 12 12"
          dur="0.9s"
          repeatCount="indefinite"
        />
      </path>
    </svg>
  )
}

export function WorkspaceSetupCard({ home }: { home: Home }) {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [busyAction, setBusyAction] = useState<'clone' | 'bootstrap' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [setupCommand, setSetupCommand] = useState('')
  const [testCommand, setTestCommand] = useState('')
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>('seatbelt')
  const dirtyRef = useRef({ setup: false, test: false, sandbox: false })
  const generationRef = useRef(0)

  const setupId = useId()
  const testId = useId()
  const sandboxId = useId()

  function syncDraftFromWorkspace(next: WorkspaceInfo, force = false) {
    if (force || !dirtyRef.current.setup) {
      setSetupCommand(next.approvedSetupCmd ?? next.proposedSetupCmd ?? '')
      if (force) dirtyRef.current.setup = false
    }
    if (force || !dirtyRef.current.test) {
      setTestCommand(next.testCmd ?? '')
      if (force) dirtyRef.current.test = false
    }
    if (force || !dirtyRef.current.sandbox) {
      setSandboxMode(next.sandboxMode)
      if (force) dirtyRef.current.sandbox = false
    }
  }

  async function loadWorkspace(quiet = false) {
    const req = ++generationRef.current
    if (!quiet) {
      setLoading(true)
      setLoadError('')
      setUnavailable(false)
    }
    try {
      const response = await fetch(
        `/api/v1/onboarding/projects/${encodeURIComponent(home.id)}/workspace`,
        {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
        },
      )
      if (req !== generationRef.current) return
      if (response.status === 404 || response.status === 401 || response.status === 403) {
        setWorkspace(null)
        setUnavailable(true)
        return
      }
      const data: unknown = await response.json().catch(() => null)
      if (req !== generationRef.current) return
      if (!response.ok) {
        const message =
          data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
            ? data.error
            : 'Workspace status unavailable.'
        throw new Error(message)
      }
      if (!isWorkspaceResponse(data)) {
        throw new Error('Unexpected workspace response format.')
      }
      setWorkspace(data.workspace)
      setUnavailable(false)
      setLoadError('')
      syncDraftFromWorkspace(data.workspace)
    } catch (err) {
      if (req !== generationRef.current || quiet) return
      setLoadError(err instanceof Error ? err.message : 'Workspace status unavailable.')
    } finally {
      if (req === generationRef.current && !quiet) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    dirtyRef.current = { setup: false, test: false, sandbox: false }
    setWorkspace(null)
    setError('')
    setNotice('')
    void loadWorkspace(false)
    return () => {
      generationRef.current++
    }
  }, [home.id])

  useEffect(() => {
    if (!workspace || workspace.status !== 'bootstrapping' || busyAction !== null) return
    const timer = setInterval(() => {
      void loadWorkspace(true)
    }, 3000)
    return () => clearInterval(timer)
  }, [workspace?.status, busyAction, home.id])

  async function handleClone() {
    const req = ++generationRef.current
    setBusyAction('clone')
    setError('')
    setNotice('')
    try {
      const response = await fetch(
        `/api/v1/onboarding/projects/${encodeURIComponent(home.id)}/workspace/clone`,
        {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
        },
      )
      const data: unknown = await response.json().catch(() => null)
      if (req !== generationRef.current) return
      if (response.status === 404) {
        throw new Error('Workspace clone endpoint is unavailable on this server.')
      }
      if (!response.ok) {
        const message =
          data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
            ? data.error
            : 'Unable to clone repository.'
        throw new Error(message)
      }
      if (!isWorkspaceResponse(data)) {
        throw new Error('Unexpected workspace response format.')
      }
      setWorkspace(data.workspace)
      syncDraftFromWorkspace(data.workspace, true)
      if (data.workspace.status === 'failed') {
        setError(data.workspace.lastError ?? 'Repository inspection failed.')
      } else {
        setNotice(
          'Repository cloned read-only with zero scripts executed. Review the setup command before bootstrapping.',
        )
      }
    } catch (err) {
      if (req === generationRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to clone repository.')
      }
    } finally {
      if (req === generationRef.current) setBusyAction(null)
    }
  }

  async function handleBootstrap() {
    const trimmedSetup = setupCommand.trim()
    if (!trimmedSetup || !workspace || workspace.status === 'not_cloned') return
    const trimmedTest = testCommand.trim()
    const body: {
      approved: true
      setupCommand: string
      testCommand?: string
      sandboxMode: SandboxMode
    } = {
      approved: true,
      setupCommand: trimmedSetup,
      sandboxMode,
    }
    if (trimmedTest) body.testCommand = trimmedTest

    const req = ++generationRef.current
    setBusyAction('bootstrap')
    setError('')
    setNotice('')
    try {
      const response = await fetch(
        `/api/v1/onboarding/projects/${encodeURIComponent(home.id)}/workspace/bootstrap`,
        {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      const data: unknown = await response.json().catch(() => null)
      if (req !== generationRef.current) return
      if (response.status === 404) {
        throw new Error('Workspace bootstrap endpoint is unavailable on this server.')
      }
      if (!response.ok) {
        const message =
          data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
            ? data.error
            : 'Unable to bootstrap workspace environment.'
        throw new Error(message)
      }
      if (!isWorkspaceResponse(data)) {
        throw new Error('Unexpected workspace response format.')
      }
      setWorkspace(data.workspace)
      syncDraftFromWorkspace(data.workspace, true)
      if (data.workspace.status === 'ready') {
        setNotice(
          data.workspace.baseEnvReadonly
            ? 'Workspace bootstrapped and shared base environment locked read-only.'
            : 'Workspace environment bootstrapped and ready.',
        )
      } else if (data.workspace.status === 'bootstrapping') {
        setNotice('Bootstrap started. Checking status automatically…')
      } else if (data.workspace.status === 'failed') {
        setError(data.workspace.lastError ?? 'Workspace bootstrap failed.')
      }
    } catch (err) {
      if (req === generationRef.current) {
        setError(
          err instanceof Error ? err.message : 'Unable to bootstrap workspace environment.',
        )
      }
    } finally {
      if (req === generationRef.current) setBusyAction(null)
    }
  }

  if (unavailable || (loading && !workspace)) return null

  if (!workspace) {
    if (!loadError) return null
    return (
      <div className="wh-workspace-card wh-workspace-unavailable" role="status">
        <span className="wh-workspace-title">
          <FolderGit2 size={15} aria-hidden="true" />
          Workspace &amp; Environment
        </span>
        <span className="muted">{loadError}</span>
        <button type="button" className="btn" onClick={() => void loadWorkspace(false)}>
          Retry
        </button>
      </div>
    )
  }

  const statusMeta = getStatusMeta(workspace)
  const connectedRepo = workspace.repoFullName ?? home.review?.report.repository.name ?? null
  const isBusy = busyAction !== null
  const isBootstrapping = workspace.status === 'bootstrapping'
  const isCloned = workspace.status !== 'not_cloned'
  const canBootstrap = isCloned && !isBusy && !isBootstrapping && setupCommand.trim().length > 0
  const displayedError = error || workspace.lastError || ''
  const sanitizedLog = workspace.lastLog ? sanitizeLog(workspace.lastLog) : ''
  const sanitizedConventions = workspace.conventionsSummary
    ? sanitizeLog(workspace.conventionsSummary)
    : ''
  const worktreeLabel =
    workspace.worktreeCount === 1
      ? '1 active worktree'
      : `${workspace.worktreeCount} active worktrees`

  return (
    <details className="wh-workspace-card">
      <summary className="wh-workspace-summary">
        <span className="wh-workspace-title">
          <FolderGit2 size={15} aria-hidden="true" />
          Workspace &amp; Environment
        </span>
        <span className={`wh-status-chip wh-workspace-status ${statusMeta.tone}`}>
          {(isBootstrapping || busyAction === 'bootstrap') && <InlineSpinner />}
          {statusMeta.label}
        </span>
        {workspace.detectedStack && (
          <span className="wh-status-chip">{workspace.detectedStack}</span>
        )}
        <span className="wh-status-chip is-muted">{worktreeLabel}</span>
      </summary>

      <div className="wh-workspace-body">
        {!connectedRepo ? (
          <p className="muted">
            Connect a GitHub repository first to clone and bootstrap an isolated workspace for this
            project.
          </p>
        ) : (
          <>
            <div className="wh-workspace-meta">
              <span className="wh-workspace-repo">{connectedRepo}</span>
              {workspace.clonePath && (
                <code className="wh-workspace-path" title={workspace.clonePath}>
                  {workspace.clonePath}
                </code>
              )}
              {workspace.baseEnvPath && (
                <span className="wh-workspace-env">
                  {workspace.baseEnvReadonly && <Lock size={12} aria-hidden="true" />}
                  <code>{workspace.baseEnvPath}</code>
                  {workspace.baseEnvReadonly && ' (read-only)'}
                </span>
              )}
              {workspace.updatedAt && (
                <span className="muted">
                  Updated <Timestamp value={workspace.updatedAt} timeZone="local" />
                </span>
              )}
            </div>

            <div className="wh-workspace-clone-row">
              <button
                type="button"
                className="btn"
                disabled={isBusy || isBootstrapping}
                onClick={() => void handleClone()}
              >
                {busyAction === 'clone' ? (
                  <>
                    <InlineSpinner />
                    {isCloned ? 'Refreshing clone…' : 'Cloning & inspecting…'}
                  </>
                ) : (
                  <>
                    <RefreshCw size={14} aria-hidden="true" />
                    {isCloned ? 'Refresh repo clone' : 'Clone & inspect repo'}
                  </>
                )}
              </button>
              <small className="field-hint">
                Read-only clone &amp; stack inspection. Executes zero repository scripts.
              </small>
            </div>

            <div className="wh-workspace-fields">
              <label htmlFor={setupId}>
                Setup command
                <input
                  id={setupId}
                  type="text"
                  className="wh-workspace-mono"
                  placeholder="e.g. uv sync --frozen"
                  value={setupCommand}
                  disabled={isBusy || isBootstrapping}
                  onChange={(e) => {
                    dirtyRef.current.setup = true
                    setSetupCommand(e.target.value)
                  }}
                />
              </label>

              <label htmlFor={testId}>
                Test command <span className="muted">(optional)</span>
                <input
                  id={testId}
                  type="text"
                  className="wh-workspace-mono"
                  placeholder="e.g. pytest"
                  value={testCommand}
                  disabled={isBusy || isBootstrapping}
                  onChange={(e) => {
                    dirtyRef.current.test = true
                    setTestCommand(e.target.value)
                  }}
                />
              </label>

              <label htmlFor={sandboxId}>
                Isolation mode
                <select
                  id={sandboxId}
                  value={sandboxMode}
                  disabled={isBusy || isBootstrapping}
                  onChange={(e) => {
                    dirtyRef.current.sandbox = true
                    setSandboxMode(
                      e.target.value === 'stripped_env' ? 'stripped_env' : 'seatbelt',
                    )
                  }}
                >
                  <option value="seatbelt">macOS Seatbelt sandbox (Recommended)</option>
                  <option value="stripped_env">Stripped environment only</option>
                </select>
              </label>
            </div>

            <div className="wh-workspace-security-note">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>
                Shared base <code>.venv</code> is locked read-only; each agent works in an
                isolated git worktree with stripped secrets.
              </span>
            </div>

            <div className="wh-action-row">
              <button
                type="button"
                className="btn primary"
                disabled={!canBootstrap}
                onClick={() => void handleBootstrap()}
              >
                {busyAction === 'bootstrap' || isBootstrapping ? (
                  <>
                    <InlineSpinner />
                    Bootstrapping…
                  </>
                ) : (
                  'Approve & Bootstrap'
                )}
              </button>
              {!isCloned && (
                <small className="field-hint">Clone the repository first to approve setup.</small>
              )}
              {notice && (
                <p role="status" className="notice wh-inline-notice" aria-live="polite">
                  {notice}
                </p>
              )}
            </div>

            {displayedError && (
              <div role="alert" className="wh-inline-alert is-error">
                <p>{displayedError}</p>
              </div>
            )}

            {sanitizedConventions && (
              <details className="wh-workspace-subdetails">
                <summary>Detected README / CONTRIBUTING conventions</summary>
                <pre className="wh-workspace-pre">{sanitizedConventions}</pre>
              </details>
            )}

            {sanitizedLog && (
              <details className="wh-workspace-subdetails">
                <summary>Bootstrap log</summary>
                <pre className="wh-workspace-pre">{sanitizedLog}</pre>
              </details>
            )}
          </>
        )}
      </div>
    </details>
  )
}
