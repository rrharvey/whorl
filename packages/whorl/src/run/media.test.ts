import { conversationId, tenantId, type ContentPart } from '../events/index.js'
import { MemoryDriver } from '../memory/index.js'
import { describe, expect, it } from 'vitest'
import { sha256 } from './content.js'
import { isTextMedia, readRefContent, refPart, storeFile } from './media.js'

const scope = { tenantId: tenantId('t'), conversationId: conversationId('c') }

describe('storeFile', () => {
  it('writes the blob and returns a ref part that names it, with the file name', async () => {
    const driver = new MemoryDriver()
    const data = new Uint8Array([1, 2, 3])
    const part = await storeFile(driver, scope, { data, mediaType: 'image/png', name: 'a.png' }, [
      'user-content',
    ])
    expect(part).toMatchObject({
      kind: 'ref',
      mediaType: 'image/png',
      bytes: 3,
      hash: sha256(data),
      tags: ['user-content'],
      name: 'a.png',
    })
    expect(await driver.readBlob(scope, part.uri)).toStrictEqual(data)
  })
})

describe('readRefContent', () => {
  it('reads every ref on the path once, and leaves out what the store lacks and every secret', async () => {
    const driver = new MemoryDriver()
    const stored = await storeFile(
      driver,
      scope,
      { data: new Uint8Array([7]), mediaType: 'image/png' },
      [],
    )
    const missing: ContentPart = { ...stored, uri: 'blob:nothing-here' }
    const secret: ContentPart = { ...stored, uri: 'blob:secret', tags: ['secret'] }
    const found = await readRefContent(driver, scope, [
      { parts: [stored, missing] },
      { parts: [stored, secret] },
    ])
    expect([...found.keys()]).toStrictEqual([stored.uri])
  })
})

describe('refPart', () => {
  it('fails with unresolvable-ref when the bytes were not read', async () => {
    const driver = new MemoryDriver()
    const stored = await storeFile(
      driver,
      scope,
      { data: new Uint8Array([7]), mediaType: 'image/png' },
      [],
    )
    expect(() => refPart(stored, new Map())).toThrow(
      expect.objectContaining({ code: 'unresolvable-ref' }),
    )
  })
})

describe('isTextMedia', () => {
  it('treats text and JSON as text, and everything else as a file', () => {
    expect(isTextMedia('text/plain; charset=utf-8')).toBe(true)
    expect(isTextMedia('text/csv')).toBe(true)
    expect(isTextMedia('application/json')).toBe(true)
    expect(isTextMedia('application/ld+json')).toBe(true)
    expect(isTextMedia('application/pdf')).toBe(false)
    expect(isTextMedia('image/png')).toBe(false)
  })
})
