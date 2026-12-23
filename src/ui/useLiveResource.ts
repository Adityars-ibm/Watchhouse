import { useCallback, useEffect, useRef, useState } from 'react'

export type UseLiveResourceOptions<T> = {
  /** Whether live loading is enabled. When false, resets loading and skips fetching. */
  enabled?: boolean
  /** Optional initial data before the first load completes. */
  initialData?: T | null
  /** Optional callback invoked on load errors (before clearing loading state). */
  onError?: (error: unknown) => void
  /** Convert an unknown caught error into a user-facing message. */
  formatError?: (error: unknown) => string
  /** Optional polling interval in milliseconds (disabled when <= 0 or undefined). */
  pollIntervalMs?: number
}

export type LiveResourceState<T> = {
  data: T | null
  loading: boolean
  refreshing: boolean
  error: string
  refresh: () => void
  setData: (next: T | null | ((prev: T | null) => T | null)) => void
  clearError: () => void
}

function defaultFormatError(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Unable to load live data.'
}

/**
 * Reusable AbortController-backed async resource hook for live panels.
 * Aborts in-flight requests on unmount or dependency/refresh changes, ignores
 * stale responses, and tracks loading, refreshing, error, and manual refresh.
 */
export function useLiveResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  options: UseLiveResourceOptions<T> = {},
): LiveResourceState<T> {
  const {
    enabled = true,
    initialData = null,
    onError,
    formatError = defaultFormatError,
    pollIntervalMs,
  } = options

  const [data, setData] = useState<T | null>(initialData)
  const [loading, setLoading] = useState<boolean>(
    enabled && initialData === null,
  )
  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [epoch, setEpoch] = useState<number>(0)

  const loaderRef = useRef(loader)
  const onErrorRef = useRef(onError)
  const formatErrorRef = useRef(formatError)
  const dataPresentRef = useRef(initialData !== null)

  loaderRef.current = loader
  onErrorRef.current = onError
  formatErrorRef.current = formatError

  const refresh = useCallback(() => {
    setEpoch((n) => n + 1)
  }, [])

  const clearError = useCallback(() => {
    setError('')
  }, [])

  const updateData = useCallback(
    (next: T | null | ((prev: T | null) => T | null)) => {
      setData((prev) => {
        const resolved =
          typeof next === 'function'
            ? (next as (prev: T | null) => T | null)(prev)
            : next
        dataPresentRef.current = resolved !== null
        return resolved
      })
    },
    [],
  )

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      setRefreshing(false)
      return
    }

    const controller = new AbortController()
    let active = true

    if (dataPresentRef.current) {
      setRefreshing(true)
    } else {
      setLoading(true)
    }
    setError('')

    Promise.resolve()
      .then(() => loaderRef.current(controller.signal))
      .then((result) => {
        if (!active || controller.signal.aborted) return
        dataPresentRef.current = result !== null
        setData(result)
        setError('')
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return
        onErrorRef.current?.(err)
        setError(formatErrorRef.current(err))
      })
      .finally(() => {
        if (!active || controller.signal.aborted) return
        setLoading(false)
        setRefreshing(false)
      })

    return () => {
      active = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, epoch, ...deps])

  useEffect(() => {
    if (!enabled || !pollIntervalMs || pollIntervalMs <= 0) return
    const timer = window.setInterval(() => {
      setEpoch((n) => n + 1)
    }, pollIntervalMs)
    return () => window.clearInterval(timer)
  }, [enabled, pollIntervalMs])

  return {
    data,
    loading,
    refreshing,
    error,
    refresh,
    setData: updateData,
    clearError,
  }
}
