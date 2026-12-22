export type AuthStatus = 'checking' | 'signed_in' | 'signed_out'

export function formatAuthError(status: number | null): string {
  if (status === 401 || status === 403) {
    return "That owner secret wasn't accepted. Check the secret and try again."
  }
  if (status === null) {
    return "Couldn't reach the Watchhouse server. Make sure it's running and try again."
  }
  return "Couldn't sign in right now. Try again in a moment."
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
