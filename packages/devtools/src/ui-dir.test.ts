import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVTOOLS_UI_PACKAGE, findUiDir } from './ui-dir.js'

// Lays out a built UI package the way an install puts it in a host's
// node_modules: a package.json, and dist/index.html beside it.
function installUi(project: string): string {
  const packageDir = join(project, 'node_modules', DEVTOOLS_UI_PACKAGE)
  mkdirSync(join(packageDir, 'dist'), { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: DEVTOOLS_UI_PACKAGE }))
  writeFileSync(join(packageDir, 'dist', 'index.html'), '<!doctype html>')
  return join(packageDir, 'dist')
}

describe('findUiDir', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'whorl-ui-dir-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function builtSibling(): string {
    const dir = join(root, 'sibling', 'dist')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<!doctype html>')
    return dir
  }

  it('prefers the built sibling package', () => {
    const sibling = builtSibling()
    installUi(join(root, 'host'))
    expect(findUiDir(join(root, 'host'), sibling)).toBe(sibling)
  })

  it("falls back to the host project's installed UI package", () => {
    const installed = installUi(join(root, 'host'))
    expect(findUiDir(join(root, 'host'), join(root, 'missing'))).toBe(installed)
  })

  it('finds the installed package from a subdirectory of the host project', () => {
    const installed = installUi(join(root, 'host'))
    const nested = join(root, 'host', 'agents', 'support')
    mkdirSync(nested, { recursive: true })
    expect(findUiDir(nested, join(root, 'missing'))).toBe(installed)
  })

  it('returns undefined when no candidate holds an index.html', () => {
    expect(findUiDir(join(root, 'host'), join(root, 'missing'))).toBeUndefined()
  })
})
