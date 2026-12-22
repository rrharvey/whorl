'use client'

import { useCallback, useEffect, useRef } from 'react'
import type { RequestHeaders } from '@rharvey/whorl/browser'

/**
 * One function, the same on every render, that answers with the headers from
 * the latest render. A page can then write its headers inline, which makes a
 * new object each time, without that looking like a change of conversation.
 *
 * @internal
 */
export function useLatestHeaders(
  headers: RequestHeaders | undefined,
): () => Promise<Readonly<Record<string, string>>> {
  const latest = useRef(headers)
  useEffect(() => {
    latest.current = headers
  }, [headers])

  return useCallback(async () => {
    const current = latest.current
    return (typeof current === 'function' ? await current() : current) ?? {}
  }, [])
}
