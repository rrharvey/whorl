import type { AddressInfo } from 'node:net'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordTurn, scriptedModel, SCOPE, TENANT } from './fixtures.test-support.js'
import { createDevtoolsServer, type DevtoolsServer } from './server.js'

function addressOf(server: { address(): string | AddressInfo | null }): AddressInfo {
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return address
}

describe('createDevtoolsServer', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  async function get(path: string): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`)
    return { status: response.status, body: await response.json() }
  }

  it('listen() binds loopback by default', async () => {
    const another = createDevtoolsServer({ driver })
    try {
      expect(addressOf(await another.listen(0)).address).toBe('127.0.0.1')
    } finally {
      await another.close()
    }
  })

  it('lists tenants', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status, body } = await get('/tenants')
    expect(status).toBe(200)
    expect(body).toEqual({ tenants: [TENANT] })
  })

  it('serves a conversation tree', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status, body } = await get(`/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
    expect(status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    expect((body as { nodes: unknown[] }).nodes).toHaveLength(2)
  })

  it('a run route with no matching run answers 200 with an empty run — not a thrown 500', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status } = await get(
      `/runs/run_does_not_exist/trace?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(200)
  })

  it('verify with no host configured answers 501, not a crash', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const runs = await get(`/conversations/${SCOPE.conversationId}/runs?tenant=${TENANT}`)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (runs.body as { runs: { runId: string }[] }).runs[0]?.runId

    const { status } = await get(
      `/runs/${runId}/verify?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(501)
  })

  it('an unknown route answers 404 as JSON', async () => {
    const { status, body } = await get('/nonsense')
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not-found' })
  })
})
