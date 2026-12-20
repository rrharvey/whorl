/**
 * Who is calling.
 *
 * REPLACE this whole file before real users reach the server. It trusts any
 * name a caller sends, so anyone can act as anyone. A real resolver checks a
 * session cookie or a signed token, and returns ids the host issued.
 */

import { IdentityRejectedError, type IdentityResolver } from '@rrharvey/whorl/http'

/** Every demo user shares one tenant. A real host gives each customer its own. */
export const DEMO_TENANT = 'demo'

const NAME = /^[a-z0-9-]{1,32}$/

/**
 * The demo user named by `Authorization: Bearer <name>`, or `undefined`.
 *
 * The principal is a stand-in id built from the name, never an email address,
 * because it lands in permanent records.
 */
export function demoUser(headers: Headers): { tenantId: string; principal: string } | undefined {
  const name = /^Bearer (.+)$/.exec(headers.get('authorization') ?? '')?.[1]
  if (name === undefined || !NAME.test(name)) return undefined
  return { tenantId: DEMO_TENANT, principal: `user_${name}` }
}

/** PLACEHOLDER. Accepts any well-formed name and checks nothing else. */
export const placeholderIdentity: IdentityResolver = ({ headers }) => {
  const user = demoUser(headers)
  if (user === undefined) throw new IdentityRejectedError(401)
  return user
}
