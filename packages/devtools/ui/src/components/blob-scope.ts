/**
 * The conversation whose files the content views may fetch. A view that shows
 * parts sits deep under the workspace, so the workspace provides its scope
 * here once instead of passing it through every view between.
 *
 * Absent means no conversation is open, and a stored file shows as its uri.
 */

import { createContext, useContext } from 'solid-js'
import type { Scope } from '../api.js'

export const BlobScope = createContext<Scope | undefined>(undefined)

export function useBlobScope(): Scope | undefined {
  return useContext(BlobScope)
}
