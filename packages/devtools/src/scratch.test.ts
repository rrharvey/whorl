import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { withScratchCheckpoints } from './scratch.js'

describe('withScratchCheckpoints', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('keeps a saved position in memory and out of the real driver', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const [stream] = await driver.listStreams(SCOPE)
    if (stream === undefined) throw new Error('the fixture recorded no stream')
    const scratch = withScratchCheckpoints(driver)

    await scratch.saveCheckpoint('reader', stream, 4)

    expect(await scratch.loadCheckpoint('reader', stream)).toBe(4)
    expect(await scratch.listCheckpoints(stream)).toEqual([{ reader: 'reader', stream, seq: 4 }])
    expect(await driver.loadCheckpoint('reader', stream)).toBe(0)
    expect(await driver.listCheckpoints(stream)).toEqual([])
  })

  it('starts every reader at 0, even where the real driver holds a position', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const [stream] = await driver.listStreams(SCOPE)
    if (stream === undefined) throw new Error('the fixture recorded no stream')
    await driver.saveCheckpoint('reader', stream, 7)

    expect(await withScratchCheckpoints(driver).loadCheckpoint('reader', stream)).toBe(0)
  })

  it('gives each wrapper its own positions', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const [stream] = await driver.listStreams(SCOPE)
    if (stream === undefined) throw new Error('the fixture recorded no stream')

    await withScratchCheckpoints(driver).saveCheckpoint('reader', stream, 4)

    expect(await withScratchCheckpoints(driver).loadCheckpoint('reader', stream)).toBe(0)
  })

  it('reads the real driver for everything else', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const scratch = withScratchCheckpoints(driver)

    expect(await scratch.listStreams(SCOPE)).toEqual(await driver.listStreams(SCOPE))
    expect(await scratch.listTenants()).toEqual(await driver.listTenants())
  })

  it('finds a position by the stream it names, not by the object', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const [stream] = await driver.listStreams(SCOPE)
    if (stream === undefined) throw new Error('the fixture recorded no stream')
    const scratch = withScratchCheckpoints(driver)

    await scratch.saveCheckpoint('reader', stream, 4)

    expect(await scratch.loadCheckpoint('reader', { ...stream })).toBe(4)
  })
})
