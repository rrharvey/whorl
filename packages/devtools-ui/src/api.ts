/**
 * Typed fetch wrappers over `packages/devtools`'s HTTP routes, one per route
 * in `server.ts`. Same-origin in production (the built UI is served by the
 * devtools server itself); proxied by `vite.config.ts` in dev.
 *
 * Only element types come from `@rharvey/whorl-devtools` via `import type`
 * (erased, no runtime code enters the bundle) — the server's envelope
 * shapes (`{tenants}`, `{conversations}`, ...) aren't exported from the
 * library, so they're declared here instead.
 */

import type {
  ConversationListing,
  ConversationTimeline,
  ConversationTreeView,
  CostReport,
  HealthReport,
  ReplayResult,
  RunListing,
  RunTaint,
  RunTrace,
  RunVerification,
  scoreRun,
  StalledRunView,
} from '@rharvey/whorl-devtools'

export type ScoreRecord = Awaited<ReturnType<typeof scoreRun>>[number]
export type ReaderLagEntry = HealthReport['readerLag'][number]
export type SuspensionWait = HealthReport['expiredSuspensions'][number]
export type FaultRecord = NonNullable<HealthReport['faults']>[number]
export type StepTaint = RunTaint['steps'][number]
export type { StalledRunView }

export class DevtoolsApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** A 501 means "this route needs a `host` the server wasn't given" — a distinct UI state, not a failure. */
export function isNotConfigured(error: unknown): boolean {
  return error instanceof DevtoolsApiError && error.status === 501
}

function hasErrorMessage(body: unknown): body is { error: string } {
  return (
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
  )
}

function errorMessageFrom(body: unknown): string {
  return hasErrorMessage(body) ? body.error : 'unknown error'
}

export function toApiError(status: number, body: unknown): DevtoolsApiError {
  return new DevtoolsApiError(status, errorMessageFrom(body))
}

async function getJson<T>(
  path: string,
  query: Record<string, string | undefined> = {},
): Promise<T> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value)
  }
  const suffix = params.toString()
  const res = await fetch(suffix.length > 0 ? `${path}?${suffix}` : path)
  const body: unknown = await res.json().catch(() => undefined)
  if (!res.ok) throw toApiError(res.status, body)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the caller states the shape it expects from this route
  return body as T
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const responseBody: unknown = await res.json().catch(() => undefined)
  if (!res.ok) throw toApiError(res.status, responseBody)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the caller states the shape it expects from this route
  return responseBody as T
}

export interface Scope {
  readonly tenant?: string
  readonly conversationId: string
}

export function fetchTenants(): Promise<{ readonly tenants: readonly string[] }> {
  return getJson('/tenants')
}

export function fetchConversations(
  tenant: string | undefined,
  principal?: string,
): Promise<{ readonly conversations: readonly ConversationListing[] }> {
  return getJson('/conversations', { tenant, principal })
}

export function fetchConversationTree(scope: Scope): Promise<ConversationTreeView> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}`, {
    tenant: scope.tenant,
  })
}

export function fetchConversationTimeline(scope: Scope): Promise<ConversationTimeline> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/events`, {
    tenant: scope.tenant,
  })
}

export function fetchConversationRuns(
  scope: Scope,
): Promise<{ readonly runs: readonly RunListing[] }> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/runs`, {
    tenant: scope.tenant,
  })
}

export function fetchConversationCost(scope: Scope): Promise<CostReport> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/cost`, {
    tenant: scope.tenant,
  })
}

export function fetchHealth(scope: Scope): Promise<HealthReport> {
  return getJson('/health', { conversation: scope.conversationId, tenant: scope.tenant })
}

export function fetchRunTrace(scope: Scope, runId: string): Promise<RunTrace> {
  return getJson(`/runs/${encodeURIComponent(runId)}/trace`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export function fetchRunCost(scope: Scope, runId: string): Promise<CostReport> {
  return getJson(`/runs/${encodeURIComponent(runId)}/cost`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export function fetchRunVerify(scope: Scope, runId: string): Promise<RunVerification> {
  return getJson(`/runs/${encodeURIComponent(runId)}/verify`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export function fetchRunScore(
  scope: Scope,
  runId: string,
): Promise<{ readonly scores: readonly ScoreRecord[] }> {
  return getJson(`/runs/${encodeURIComponent(runId)}/score`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export interface RunAddressInput {
  readonly tenantId: string
  readonly conversationId: string
  readonly runId: string
}

export interface ReplayRequest {
  readonly source: RunAddressInput
  readonly into: { readonly conversationId: string }
  readonly principal: string
  readonly prompt?: { readonly text: string; readonly version: string }
}

export function postReplay(request: ReplayRequest): Promise<ReplayResult> {
  return postJson('/replay', request)
}

export interface CompareRequest {
  readonly replay: RunAddressInput
  readonly source: RunAddressInput
}

export function postCompare(request: CompareRequest): Promise<RunTaint> {
  return postJson('/compare', request)
}
