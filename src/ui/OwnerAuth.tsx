import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { KeyRound, LogOut, X } from 'lucide-react'
import {
  formatAuthError,
  formatSignOutNotice,
  notifyAuthStatus,
  type AuthStatus,
} from './auth.ts'

export {
  DEV_FIXTURES_STORAGE_KEY,
  fixturesEnabled,
  formatAuthError,
  formatSignOutNotice,
  notifyAuthStatus,
  subscribeAuthStatus,
  type AuthStatus,
  type FixturesEnv,
} from './auth.ts'

async function submitOwnerSecret(secret: string): Promise<number | null> {
  try {
    const res = await fetch('/api/v1/auth/session', {
      method: 'POST',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${secret}` },
    })
    return res.status
  } catch {
    return null
  }
}

async function requestSignOut(): Promise<number | null> {
  try {
    const res = await fetch('/api/v1/auth/session', {
      method: 'DELETE',
      cache: 'no-store',
    })
    return res.status
  } catch {
    return null
  }
}

export type OwnerAuthPromptProps = {
  title?: string
  description?: string
  onSignedIn: () => void
  onCancel?: () => void
  autoFocusInput?: boolean
  className?: string
}

export function OwnerAuthPrompt({
  title = 'Owner sign-in',
  description = 'Enter your local owner secret to view live workspace data and take actions.',
  onSignedIn,
  onCancel,
  autoFocusInput = false,
  className,
}: OwnerAuthPromptProps) {
  const inputId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocusInput) {
      inputRef.current?.focus()
    }
  }, [autoFocusInput])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const input = inputRef.current
    const secret = input?.value.trim() ?? ''
    if (input) input.value = ''
    if (!secret) {
      setError('Enter your owner secret to continue.')
      return
    }
    setBusy(true)
    setError('')
    const status = await submitOwnerSecret(secret)
    setBusy(false)
    if (status === 200 || status === 204) {
      notifyAuthStatus('signed_in')
      onSignedIn()
      return
    }
    setError(formatAuthError(status))
  }

  const cls = className ? `wh-auth-card ${className}` : 'wh-auth-card'

  return (
    <div className={cls}>
      <div className="wh-auth-head">
        <h3>
          <KeyRound aria-hidden="true" />
          {title}
        </h3>
        {onCancel && (
          <button
            type="button"
            className="square"
            aria-label="Close sign-in dialog"
            onClick={onCancel}
          >
            <X aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="wh-auth-copy">{description}</p>
      {error && (
        <p className="wh-auth-error" role="alert">
          {error}
        </p>
      )}
      <form className="wh-auth-form" autoComplete="off" onSubmit={handleSubmit}>
        <label htmlFor={inputId}>
          Owner secret
          <input
            ref={inputRef}
            id={inputId}
            type="password"
            autoComplete="off"
            placeholder="Paste local owner secret"
            required
            disabled={busy}
          />
        </label>
        <div className="wh-auth-actions">
          {onCancel && (
            <button
              type="button"
              className="btn"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </div>
      </form>
    </div>
  )
}

export type OwnerAuthControlProps = {
  status: AuthStatus
  onSignedIn: () => void
  onSignedOut: () => void
}

export function OwnerAuthControl({
  status,
  onSignedIn,
  onSignedOut,
}: OwnerAuthControlProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (modalOpen && !dialog.open) {
      dialog.showModal()
    } else if (!modalOpen && dialog.open) {
      dialog.close()
    }
  }, [modalOpen])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    const httpStatus = await requestSignOut()
    setSigningOut(false)
    setNotice(formatSignOutNotice(httpStatus))
    notifyAuthStatus('signed_out')
    onSignedOut()
  }

  return (
    <div className="wh-auth-control">
      {status === 'signed_in' ? (
        <>
          <span className="wh-auth-pill signed-in" role="status">
            <span className="wh-auth-dot" aria-hidden="true" />
            Signed in
          </span>
          <button
            type="button"
            className="wh-auth-pill"
            onClick={handleSignOut}
            disabled={signingOut}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut aria-hidden="true" />
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </>
      ) : (
        <button
          type="button"
          className={
            status === 'signed_out'
              ? 'wh-auth-pill signed-out'
              : 'wh-auth-pill'
          }
          onClick={() => {
            setNotice('')
            setModalOpen(true)
          }}
        >
          <span className="wh-auth-dot" aria-hidden="true" />
          {status === 'checking' ? 'Session…' : 'Sign in'}
        </button>
      )}

      {notice && (
        <div className="wh-auth-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="square"
            aria-label="Dismiss notice"
            onClick={() => setNotice('')}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}

      <dialog
        ref={dialogRef}
        className="wh-auth-dialog"
        aria-label="Owner sign-in"
        onClose={() => setModalOpen(false)}
        onClick={(event) => {
          if (event.target === dialogRef.current) {
            setModalOpen(false)
          }
        }}
      >
        {modalOpen && (
          <OwnerAuthPrompt
            autoFocusInput
            onSignedIn={() => {
              setModalOpen(false)
              setNotice('')
              onSignedIn()
            }}
            onCancel={() => setModalOpen(false)}
          />
        )}
      </dialog>
    </div>
  )
}
