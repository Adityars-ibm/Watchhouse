export type AuthStatus = 'checking' | 'signed_in' | 'signed_out'
export type AuthMode = 'env' | 'local'
export type AuthStateInfo = {
  mode: AuthMode
  setupRequired: boolean
  authenticated: boolean
}

export const DEV_FIXTURES_STORAGE_KEY = 'watchhouse_dev_fixtures'

export type FixturesEnv = {
  dev?: boolean
  search?: string
  storage?: Pick<Storage, 'getItem'> | null
}

type AuthStatusListener = (status: AuthStatus) => void
const authStatusListeners = new Set<AuthStatusListener>()

export function subscribeAuthStatus(listener: AuthStatusListener): () => void {
  authStatusListeners.add(listener)
  return () => {
    authStatusListeners.delete(listener)
  }
}

export function notifyAuthStatus(status: AuthStatus): void {
  for (const listener of Array.from(authStatusListeners)) {
    listener(status)
  }
}

export function fixturesEnabled(env?: FixturesEnv): boolean {
  const isDev =
    env?.dev !== undefined
      ? env.dev
      : Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
  if (isDev) return true

  const search =
    env?.search !== undefined
      ? env.search
      : typeof window !== 'undefined'
        ? window.location.search
        : ''
  if (search) {
    const raw = search.startsWith('?') ? search.slice(1) : search
    if (new URLSearchParams(raw).get('fixtures') === '1') return true
  }

  const storage =
    env?.storage !== undefined
      ? env.storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage
            } catch {
              return null
            }
          })()
        : null
  try {
    if (storage?.getItem(DEV_FIXTURES_STORAGE_KEY) === '1') return true
  } catch {
    // Ignore storage access errors (e.g. private browsing restrictions).
  }

  return false
}

export function formatAuthError(status: number | null): string {
  if (status === 401 || status === 403) {
    return "That owner secret wasn't accepted. Check the secret and try again."
  }
  if (status === null) {
    return "Couldn't reach the Watchhouse server. Make sure it's running and try again."
  }
  return "Couldn't sign in right now. Try again in a moment."
}

export function formatSetupError(
  status: number | null,
  serverMessage?: string,
): string {
  if (status === 409) {
    return (
      serverMessage ||
      'An owner secret is already configured. Sign in with that secret instead.'
    )
  }
  if (status === 403) {
    return 'Setup is only allowed from this local Watchhouse address.'
  }
  if (status === null) {
    return "Couldn't reach the Watchhouse server. Make sure it's running and try again."
  }
  return "Couldn't create the owner secret right now. Try again in a moment."
}

export function formatSignOutNotice(status: number | null): string {
  if (status === 200 || status === 204) {
    return "You're signed out."
  }
  if (status === 404 || status === 405) {
    return 'This view is now locked. Close this browser window to end your saved session completely.'
  }
  return 'This view is now locked. If needed, close this browser window to finish signing out.'
}
