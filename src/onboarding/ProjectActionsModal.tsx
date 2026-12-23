import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Archive, Trash2 } from 'lucide-react'
import { Dialog } from '../office/presentation.tsx'
import { onboardingClient, SetupError } from './client.ts'

export function ProjectActionsModal({
  project,
  close,
  onDone,
  denied,
}: {
  project: { id: string; name: string }
  close: () => void
  onDone: (action: 'archived' | 'deleted') => void
  denied: () => void
}) {
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState<'archive' | 'delete' | null>(null)
  const [error, setError] = useState<{ status: number; message: string } | null>(
    null,
  )
  const abortRef = useRef<AbortController | null>(null)
  const confirmInputId = useId()

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const matchesExactName = confirmName === project.name

  async function handleArchive() {
    if (busy) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy('archive')
    setError(null)
    try {
      await onboardingClient(controller.signal).archiveProject(project.id)
      if (controller.signal.aborted) return
      onDone('archived')
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof SetupError && (err.status === 401 || err.status === 403)) {
        denied()
        return
      }
      setError({
        status: err instanceof SetupError ? err.status : 0,
        message:
          err instanceof SetupError
            ? err.message
            : 'Unable to archive project. Try again.',
      })
    } finally {
      if (abortRef.current === controller) {
        setBusy(null)
      }
    }
  }

  async function handleDelete() {
    if (busy || !matchesExactName) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy('delete')
    setError(null)
    try {
      await onboardingClient(controller.signal).deleteProject(
        project.id,
        confirmName,
      )
      if (controller.signal.aborted) return
      onDone('deleted')
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof SetupError && (err.status === 401 || err.status === 403)) {
        denied()
        return
      }
      setError({
        status: err instanceof SetupError ? err.status : 0,
        message:
          err instanceof SetupError
            ? err.message
            : 'Unable to delete project. Try again.',
      })
    } finally {
      if (abortRef.current === controller) {
        setBusy(null)
      }
    }
  }

  return (
    <Dialog
      title="Manage project"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="project-actions">
        <p className="project-actions-intro">
          Managing <strong className="project-actions-name">{project.name}</strong>
        </p>

        {error && (
          <div role="alert" className="project-action-error">
            <AlertTriangle aria-hidden="true" />
            <div>
              <p>{error.message}</p>
              {error.status === 409 && (
                <small>
                  Wait for or cancel active and queued runs in Run Control, then
                  try again.
                </small>
              )}
            </div>
          </div>
        )}

        <section
          className="project-action-card"
          aria-labelledby="archive-project-heading"
        >
          <div className="project-action-head">
            <Archive aria-hidden="true" />
            <h3 id="archive-project-heading">Archive project</h3>
          </div>
          <p>
            Reversibly hides this project from Live Office and the project
            switcher, and pauses future runs. Full SQLite audit history and your
            local workspace are kept intact so you can restore it anytime from
            Archived projects.
          </p>
          <div className="project-action-footer">
            <button
              type="button"
              className="btn"
              disabled={busy !== null}
              onClick={handleArchive}
            >
              {busy === 'archive' ? 'Archiving…' : 'Archive project'}
            </button>
          </div>
        </section>

        <section
          className="project-action-card danger"
          aria-labelledby="delete-project-heading"
        >
          <div className="project-action-head">
            <Trash2 aria-hidden="true" />
            <h3 id="delete-project-heading">Delete project permanently</h3>
          </div>
          <p>
            Permanently removes Watchhouse records for this project along with
            local managed agent worktrees and environments.{' '}
            <strong>This does NOT delete the GitHub repository.</strong>
          </p>
          <div className="project-action-confirm">
            <label htmlFor={confirmInputId}>
              Type <strong>{project.name}</strong> to confirm permanent deletion
            </label>
            <input
              id={confirmInputId}
              type="text"
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              placeholder={project.name}
              autoComplete="off"
              spellCheck={false}
              disabled={busy !== null}
            />
          </div>
          <div className="project-action-footer">
            <button
              type="button"
              className="btn danger"
              disabled={busy !== null || !matchesExactName}
              onClick={handleDelete}
            >
              {busy === 'delete' ? 'Deleting…' : 'Delete permanently'}
            </button>
          </div>
        </section>
      </div>
    </Dialog>
  )
}
