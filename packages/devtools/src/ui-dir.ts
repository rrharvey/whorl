/**
 * Where `whorl-dev` finds the built web UI when neither `--ui` nor the config
 * file's `uiDir` names one.
 *
 * The UI ships inside this package, in `ui/dist`, beside the compiled
 * `dist`. A whorl clone builds it with `pnpm --filter @rrharvey/whorl-devtools
 * build:ui`, and the published package carries it already built.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The built UI this package carries: `ui/dist`, beside the compiled `dist`. */
export const BUNDLED_UI_DIR = fileURLToPath(new URL('../ui/dist', import.meta.url))

/**
 * The UI directory to serve when none was named, or `undefined` when it holds
 * no `index.html`, as in a clone that has not built the UI yet. `uiDir`
 * exists so tests can point somewhere other than the real build.
 */
export function findUiDir(uiDir: string = BUNDLED_UI_DIR): string | undefined {
  return existsSync(join(uiDir, 'index.html')) ? uiDir : undefined
}
