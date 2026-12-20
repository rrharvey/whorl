/**
 * The browser entry has to load in a browser. A value import that reaches a
 * part's index file pulls in that whole part, and several parts use
 * `node:crypto`, which no browser has. So this walks every module the entry
 * loads at runtime and fails on any `node:` import, naming the chain that
 * reached it.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

// Type-only imports vanish from the built code, so they are skipped. A
// statement runs from `import` or `export` to the next `from '...'`.
const RUNTIME_IMPORT = /^(?:import|export)\s+(?!type\s)[^']*?from\s*'([^']+)'|^import\s*'([^']+)'/gm

function nodeImports(entry: string): string[] {
  const reachedFrom = new Map<string, string | undefined>()
  const found: string[] = []
  const visit = (file: string, from: string | undefined): void => {
    if (reachedFrom.has(file)) return
    reachedFrom.set(file, from)
    for (const match of readFileSync(file, 'utf8').matchAll(RUNTIME_IMPORT)) {
      const spec = match[1] ?? match[2] ?? ''
      if (spec.startsWith('.')) {
        visit(normalize(join(dirname(file), spec.replace(/\.js$/, '.ts'))), file)
      } else if (spec.startsWith('node:')) {
        const chain = [file]
        for (let at = reachedFrom.get(file); at !== undefined; at = reachedFrom.get(at)) {
          chain.push(at)
        }
        found.push(`${spec} <- ${chain.map((each) => relative(SRC, each)).join(' <- ')}`)
      }
    }
  }
  visit(join(SRC, entry), undefined)
  return found
}

describe('the browser entry', () => {
  it('loads no Node module at runtime', () => {
    expect(nodeImports('browser/index.ts')).toEqual([])
  })
})
