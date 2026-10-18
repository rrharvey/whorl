/**
 * Where `whorl-serve` looks for the built web UI when neither `--ui` nor the
 * config file's `uiDir` names one.
 *
 * The UI ships as its own package, `@rrharvey/whorl-devtools-ui`, whose
 * `dist/` holds the built static files. This package does not depend on it,
 * because the UI imports this package's types and the two would form a
 * cycle. So the lookup tries the two places the UI package can sit:
 *
 * 1. Beside this package. That is `packages/devtools-ui` inside the whorl
 *    workspace, and also `node_modules/@rrharvey/whorl-devtools-ui` when npm
 *    installs both packages into one flat `node_modules`.
 * 2. In the host project's own dependencies: the nearest
 *    `node_modules/@rrharvey/whorl-devtools-ui` in `searchFrom` or a folder
 *    above it. pnpm keeps each package in its own folder, so the first place
 *    misses there, and this one finds the UI package the host listed beside
 *    `@rrharvey/whorl-devtools`.
 *
 * The walk up the folders is written out by hand. Node's own package lookup
 * also searches the folders in `NODE_PATH`, and pnpm puts its private store
 * there for scripts it runs, so that lookup could pick up a UI package the
 * host never listed.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEVTOOLS_UI_PACKAGE = '@rrharvey/whorl-devtools-ui'

const SIBLING_UI_DIR = fileURLToPath(new URL('../../devtools-ui/dist', import.meta.url))

function hasIndex(dir: string): boolean {
  return existsSync(join(dir, 'index.html'))
}

/**
 * The built `dist/` of the nearest installed UI package at or above
 * `searchFrom`, or `undefined` when no folder on the way up has one.
 */
export function installedUiDir(searchFrom: string): string | undefined {
  let dir = resolve(searchFrom)
  for (;;) {
    const candidate = join(dir, 'node_modules', DEVTOOLS_UI_PACKAGE, 'dist')
    if (hasIndex(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * The first candidate UI directory that holds an `index.html`, or
 * `undefined` when none does. `siblingDir` exists so tests can point the
 * first candidate somewhere other than this package's real neighbour.
 */
export function findUiDir(
  searchFrom: string,
  siblingDir: string = SIBLING_UI_DIR,
): string | undefined {
  if (hasIndex(siblingDir)) return siblingDir
  return installedUiDir(searchFrom)
}
