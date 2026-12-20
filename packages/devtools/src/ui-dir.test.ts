import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findUiDir } from './ui-dir.js'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'whorl-ui-dir-'))
  roots.push(root)
  return root
}

describe('findUiDir', () => {
  it('answers a built UI directory', () => {
    const ui = join(folder(), 'dist')
    mkdirSync(ui)
    writeFileSync(join(ui, 'index.html'), '<!doctype html>')
    expect(findUiDir(ui)).toBe(ui)
  })

  it('answers undefined when the UI has not been built', () => {
    expect(findUiDir(join(folder(), 'missing'))).toBeUndefined()
  })
})
