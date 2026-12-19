// Shared JSON boundary for the two owner panels. No browser state is kept here.
export type Check = (value: unknown) => boolean
export const text = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim()
export const id = (v: unknown): v is string =>
  text(v) && v !== '.' && v !== '..' && !/[\s\x00-\x1f\x7f/\\?#]/.test(v)
export const bool: Check = (v) => typeof v === 'boolean'
export const count: Check = (v) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
export const choice =
  (...values: unknown[]): Check =>
  (v) =>
    values.includes(v)
export const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v)
export const array =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && Array.from(v).every(check)
export function shape<T extends object>(fields: Record<keyof T, Check>) {
  const keys = Object.keys(fields) as (keyof T)[]
  return (v: unknown): v is T => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false
    return (
      Object.keys(v).length === keys.length &&
      keys.every(
        (k) =>
          Object.hasOwn(v, k) && fields[k]((v as Record<keyof T, unknown>)[k]),
      )
    )
  }
}
export function utc(v: unknown): v is string {
  if (!text(v) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v))
    return false
  const time = Date.parse(v)
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 19) === v.slice(0, 19)
  )
}
export function httpsUrl(v: unknown): v is string {
  if (
    !text(v) ||
    !/^https:\/\/[^/?#]/i.test(v) ||
    /[\s\\\x00-\x1f\x7f]/.test(v)
  )
    return false
  const url = URL.parse(v)
  return (
    !!url?.hostname &&
    !url.username &&
    !url.password &&
    !v.split('/')[2].includes('@')
  )
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number) {
    super(
      status === 401
        ? 'Start an owner session in Runs → Live control and try again.'
        : status === 403
          ? 'Access denied. Check your project permissions.'
          : status === 409
            ? 'This request has changed. Refresh to review it.'
            : status >= 200 && status < 300
              ? 'Invalid response from Watchhouse.'
              : 'Watchhouse could not complete this request. Refresh to check the latest state.',
    )
    this.status = status
  }
}

export async function apiJson(
  path: string,
  signal: AbortSignal,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const post = body !== undefined
  try {
    const response = await fetchImpl(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      method: post ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(post
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    if (!response.ok) throw new ApiError(response.status)
    if (response.status === 204) return null
    return await response.json().catch(() => {
      throw new ApiError(response.status)
    })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(503)
  }
}
