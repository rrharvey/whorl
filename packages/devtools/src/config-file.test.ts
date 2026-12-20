import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findConfigPath } from './config-file.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function folder(...files: string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'whorl-config-'))
  directories.push(directory)
  for (const file of files) writeFileSync(join(directory, file), 'export default {}\n')
  return directory
}

describe('findConfigPath', () => {
  it('finds whorl.config.ts first', () => {
    const cwd = folder('whorl.config.mjs', 'whorl.config.ts')
    expect(findConfigPath(undefined, cwd)).toBe('./whorl.config.ts')
  })

  it('falls back to the JavaScript names', () => {
    expect(findConfigPath(undefined, folder('whorl.config.js'))).toBe('./whorl.config.js')
  })

  it('answers undefined in a folder with no config', () => {
    expect(findConfigPath(undefined, folder())).toBeUndefined()
  })

  it('asks for a rename when only the old name is there', () => {
    expect(() => findConfigPath(undefined, folder('devtools.local.mjs'))).toThrow(
      'rename devtools.local.mjs to whorl.config.mjs',
    )
  })

  it('takes the flag over every default, and refuses one that does not exist', () => {
    const cwd = folder('whorl.config.ts', 'other.mjs')
    expect(findConfigPath('other.mjs', cwd)).toBe('other.mjs')
    expect(() => findConfigPath('missing.mjs', cwd)).toThrow('no config at missing.mjs')
  })
})
