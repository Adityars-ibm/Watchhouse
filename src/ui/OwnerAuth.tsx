import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, KeyRound, LogOut, RefreshCw, X } from 'lucide-react'
import {
  formatAuthError,
  formatSetupError,
  formatSignOutNotice,
  notifyAuthStatus,
  type AuthMode,
  type AuthStateInfo,
  type AuthStatus,
} from './auth.ts'

export {
  DEV_FIXTURES_STORAGE_KEY,
  fixturesEnabled,
  formatAuthError,
  formatSetupError,
  formatSignOutNotice,
  notifyAuthStatus,
  subscribeAuthStatus,
  type AuthMode,
  type AuthStateInfo,
  type AuthStatus,
  type FixturesEnv,
} from './auth.ts'

async function fetchAuthState(signal: AbortSignal): Promise<AuthStateInfo | null> {
  try {
    const res = await fetch('/api/v1/auth/status', {
      method: 'GET',
      cache: 'no-store',
      signal,
    })
    if (!res.ok) return null
    const data: unknown = await res.json().catch(() => null)
    if (!data || typeof data !== 'object') return null
    const mode = (data as { mode?: unknown }).mode
    const setupRequired = (data as { setupRequired?: unknown }).setupRequired
    const authenticated = (data as { authenticated?: unknown }).authenticated
    if ((mode !== 'env' && mode !== 'local') || typeof setupRequired !== 'boolean') {
      return null
    }
    return {
      mode,
      setupRequired,
      authenticated: Boolean(authenticated),
    }
  } catch {
    return null
  }
}

async function submitOwnerSecret(
  secret: string,
  remember: boolean,
): Promise<number | null> {
  try {
    const res = await fetch('/api/v1/auth/session', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ remember }),
    })
    return res.status
  } catch {
    return null
  }
}

async function requestGeneratedSecret(options: {
  replace: boolean
  remember: boolean
}): Promise<{
  status: number | null
  secret?: string
  replaced?: boolean
  error?: string
}> {
  try {
    const res = await fetch('/api/v1/auth/setup', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    })
    const payload: unknown = await res.json().catch(() => null)
    if (res.ok && payload && typeof payload === 'object') {
      const secret = (payload as { secret?: unknown }).secret
      const replaced = (payload as { replaced?: unknown }).replaced
      if (typeof secret === 'string' && secret.length > 0) {
        return {
          status: res.status,
          secret,
          replaced: replaced === true,
        }
      }
    }
    const error =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : undefined
    return { status: res.status, error }
  } catch {
    return { status: null }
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
  onPendingSaveChange?: (pending: boolean) => void
  autoFocusInput?: boolean
  className?: string
}

export function OwnerAuthPrompt({
  title = 'Owner sign-in',
  description = 'Enter your local owner secret to view live workspace data and take actions.',
  onSignedIn,
  onCancel,
  onPendingSaveChange,
  autoFocusInput = false,
  className,
}: OwnerAuthPromptProps) {
  const inputId = useId()
  const rememberId = useId()
  const [stateLoaded, setStateLoaded] = useState(false)
  const [authMode, setAuthMode] = useState<AuthMode>('env')
  const [setupRequired, setSetupRequired] = useState(false)
  const [view, setView] = useState<'signin' | 'create'>('signin')
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null)
  const [wasReplaced, setWasReplaced] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const retryAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      retryAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetchAuthState(controller.signal).then((state) => {
      if (controller.signal.aborted) return
      if (state) {
        setAuthMode(state.mode)
        setSetupRequired(state.setupRequired)
        if (state.setupRequired) {
          setView('create')
        }
      }
      setStateLoaded(true)
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (stateLoaded && autoFocusInput && view === 'signin' && !generatedSecret) {
      inputRef.current?.focus()
    }
  }, [stateLoaded, autoFocusInput, view, generatedSecret])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    onPendingSaveChange?.(generatedSecret !== null)
  }, [generatedSecret, onPendingSaveChange])

  async function handleCopyGenerated() {
    if (!generatedSecret) return
    setCopyError('')
    try {
      await navigator.clipboard.writeText(generatedSecret)
      setCopied(true)
    } catch {
      setCopied(false)
      setCopyError("Couldn't copy automatically. Select the secret and copy it.")
    }
  }

  function handleContinueAfterSetup() {
    setGeneratedSecret(null)
    setCopied(false)
    setCopyError('')
    setSetupRequired(false)
    onPendingSaveChange?.(false)
    notifyAuthStatus('signed_in')
    onSignedIn()
  }

  async function handleSignInSubmit(event: FormEvent<HTMLFormElement>) {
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
    const status = await submitOwnerSecret(secret, remember)
    setBusy(false)
    if (status === 200 || status === 204) {
      notifyAuthStatus('signed_in')
      onSignedIn()
      return
    }
    setError(formatAuthError(status))
  }

  async function handleGenerateSecret() {
    if (busy) return
    setBusy(true)
    setError('')
    const result = await requestGeneratedSecret({
      replace: !setupRequired,
      remember,
    })
    setBusy(false)
    if (result.status === 200 && result.secret) {
      setGeneratedSecret(result.secret)
      setWasReplaced(result.replaced === true)
      setSetupRequired(false)
      setCopied(false)
      setCopyError('')
      return
    }
    if (result.status === 409) {
      retryAbortRef.current?.abort()
      const controller = new AbortController()
      retryAbortRef.current = controller
      const latest = await fetchAuthState(controller.signal)
      if (!controller.signal.aborted && latest) {
        setAuthMode(latest.mode)
        setSetupRequired(latest.setupRequired)
        setView(latest.setupRequired ? 'create' : 'signin')
      }
    }
    setError(formatSetupError(result.status, result.error))
  }

  const cls = className ? `wh-auth-card ${className}` : 'wh-auth-card'
  const canCreateInUi = authMode === 'local'

  if (!stateLoaded) {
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
        <p className="wh-auth-copy" role="status">
          Checking sign-in status…
        </p>
      </div>
    )
  }

  if (generatedSecret) {
    return (
      <div className={cls}>
        <div className="wh-auth-head">
          <h3>
            <KeyRound aria-hidden="true" />
            {wasReplaced ? 'New owner secret created' : 'Owner secret created'}
          </h3>
        </div>
        <p className="wh-auth-copy">
          Save this secret somewhere safe—you will need it to sign in later,
          and it will not be shown again.
          {wasReplaced ? ' Your previous secret has been replaced.' : ''}
        </p>
        <div className="wh-auth-secret-box">
          <code data-testid="generated-owner-secret">{generatedSecret}</code>
          <button
            type="button"
            className="btn"
            onClick={handleCopyGenerated}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        {copyError && (
          <p className="wh-auth-error" role="alert">
            {copyError}
          </p>
        )}
        <div className="wh-auth-actions">
          <button
            type="button"
            className="btn primary"
            onClick={handleContinueAfterSetup}
          >
            Continue to Watchhouse
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={cls}>
      <div className="wh-auth-head">
        <h3>
          <KeyRound aria-hidden="true" />
          {setupRequired
            ? 'Create owner secret'
            : view === 'create'
              ? 'Create new secret'
              : title}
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

      {canCreateInUi && !setupRequired && (
        <div className="wh-auth-tabs" role="group" aria-label="Owner access options">
          <button
            type="button"
            aria-pressed={view === 'signin'}
            className={view === 'signin' ? 'wh-auth-tab active' : 'wh-auth-tab'}
            onClick={() => {
              setView('signin')
              setError('')
            }}
            disabled={busy}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={view === 'create'}
            className={view === 'create' ? 'wh-auth-tab active' : 'wh-auth-tab'}
            onClick={() => {
              setView('create')
              setError('')
            }}
            disabled={busy}
          >
            Create secret
          </button>
        </div>
      )}

      {error && (
        <p className="wh-auth-error" role="alert">
          {error}
        </p>
      )}

      {canCreateInUi && view === 'create' ? (
        <div className="wh-auth-form">
          <p className="wh-auth-copy">
            {setupRequired
              ? 'No owner secret is set yet. Watchhouse will generate one for you automatically and sign you in.'
              : 'Watchhouse will generate a new owner secret for you, replace your current secret, and sign out any other saved sessions.'}
          </p>
          <label className="wh-auth-check" htmlFor={rememberId}>
            <input
              id={rememberId}
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              disabled={busy}
            />
            Keep me signed in (30 days)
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
            <button
              type="button"
              className="btn primary"
              onClick={handleGenerateSecret}
              disabled={busy}
            >
              <RefreshCw aria-hidden="true" />
              {busy
                ? 'Creating…'
                : setupRequired
                  ? 'Create secret'
                  : 'Create new secret'}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="wh-auth-form"
          autoComplete="off"
          onSubmit={handleSignInSubmit}
        >
          <p className="wh-auth-copy">{description}</p>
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
          <label className="wh-auth-check" htmlFor={rememberId}>
            <input
              id={rememberId}
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              disabled={busy}
            />
            Keep me signed in (30 days)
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
      )}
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
  const [secretPendingSave, setSecretPendingSave] = useState(false)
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
        onCancel={(event) => {
          if (secretPendingSave) {
            event.preventDefault()
          }
        }}
        onClose={() => {
          if (!secretPendingSave) {
            setModalOpen(false)
          }
        }}
        onClick={(event) => {
          if (event.target === dialogRef.current && !secretPendingSave) {
            setModalOpen(false)
          }
        }}
      >
        {modalOpen && (
          <OwnerAuthPrompt
            autoFocusInput
            onPendingSaveChange={setSecretPendingSave}
            onSignedIn={() => {
              setSecretPendingSave(false)
              setModalOpen(false)
              setNotice('')
              onSignedIn()
            }}
            onCancel={() => {
              setSecretPendingSave(false)
              setModalOpen(false)
            }}
          />
        )}
      </dialog>
    </div>
  )
}
