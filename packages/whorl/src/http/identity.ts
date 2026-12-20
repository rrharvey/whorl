/**
 * Who is asking: the one question the HTTP host does not answer for itself.
 *
 * The host never reads a tenant or a principal out of a request body or query
 * string. A caller could write anything there. Instead every route hands the
 * request's method, URL and headers to an `IdentityResolver` the host author
 * supplies, and uses the tenant and principal it returns. How the resolver
 * gets them (a bearer token, a session cookie, a header set by a trusted proxy)
 * is the host author's choice, and nothing here assumes one.
 */

/**
 * The parts of an incoming request a resolver may look at. The body is never included.
 *
 * @stable
 */
export interface IdentityRequest {
  readonly method: string
  readonly url: URL
  readonly headers: Headers
}

/**
 * The tenant every read and write of this request is confined to, and the
 * principal recorded as the actor on everything it writes.
 *
 * `principal` lands in permanent records, so it has to be a stand-in id the
 * host issued, such as `usr_8f3k2`, and never a name or an email. The host
 * keeps the mapping from that id to a person outside the event log.
 *
 * @stable
 */
export interface ResolvedIdentity {
  readonly tenantId: string
  readonly principal: string
  /**
   * A value for the turns this request starts or resumes, such as a database
   * handle or the signed-in user's record. Every tool, hook and guardrail
   * reads it as `host`. Whorl never writes it to the log.
   */
  readonly hostContext?: unknown
}

/**
 * Turns a request into an identity, or throws `IdentityRejectedError` to
 * refuse it. Any other throw answers 500, because it means the resolver
 * itself broke.
 *
 * @stable
 */
export type IdentityResolver = (
  request: IdentityRequest,
) => ResolvedIdentity | Promise<ResolvedIdentity>

/**
 * Thrown by a resolver to refuse a request. 401 means the request proved no
 * identity at all, such as a missing or expired token. 403 means it proved one
 * that may not use these routes.
 *
 * @stable
 */
export class IdentityRejectedError extends Error {
  readonly status: 401 | 403

  constructor(status: 401 | 403, message = status === 401 ? 'unauthenticated' : 'forbidden') {
    super(message)
    this.status = status
  }
}

/**
 * A resolver that gives every request the same fixed identity and checks
 * nothing.
 *
 * It exists for a laptop: one developer, one database, a server bound to
 * localhost. Anyone who can reach a host built with it can read and write
 * every conversation in its tenant. Never put it behind a public address.
 *
 * @stable
 */
export function insecureLocalDevIdentity(
  identity: Partial<ResolvedIdentity> = {},
): IdentityResolver {
  const fixed: ResolvedIdentity = {
    tenantId: identity.tenantId ?? 'local',
    principal: identity.principal ?? 'usr_local',
  }
  return () => fixed
}
