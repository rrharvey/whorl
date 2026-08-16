#!/usr/bin/env node
/**
 * `whorl-serve`: boots `createDevtoolsServer` against a real database and a
 * built UI directory. Nothing else in this package starts a long-running
 * process — `bin.ts`/`runCli` is JSON-in/JSON-out and exits.
 *
 * Ships with no `host` by default, the same posture `cli.ts` already takes:
 * this package imports no provider package, so `/runs/:id/verify` and
 * `/replay` 501 until one is wired in. `--host-module <path>` closes that
 * gap without this file importing a provider either — it dynamically
 * `import()`s a file the caller supplies, whose default export must be a
 * `HostOptions` value.
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDriver, resolveDatabasePath } from './db.js'
import { createDevtoolsServer } from './server.js'
import type { HostOptions } from './host.js'

const DEFAULT_PORT = 4319

// A sibling-package convenience default for this repo's own use, not a
// general contract — `docs/devtools.md` says the server "knows nothing else
// about" the UI directory otherwise. `--ui` overrides this.
const DEFAULT_UI_DIR = new URL('../../devtools-ui/dist', import.meta.url).pathname

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return undefined
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`--${name} needs a value`)
  }
  return value
}

function hasDefaultExport(module: unknown): module is { default: unknown } {
  return typeof module === 'object' && module !== null && 'default' in module
}

async function loadHost(modulePath: string): Promise<HostOptions> {
  // Resolved against the caller's cwd, not this file's location, so a
  // relative `--host-module ./my-host.js` means what it looks like it means.
  const imported: unknown = await import(pathToFileURL(resolve(process.cwd(), modulePath)).href)
  if (!hasDefaultExport(imported) || imported.default === undefined) {
    throw new Error(`${modulePath} has no default export — expected a HostOptions value`)
  }
  // The caller's module is trusted to export what it claims; a bad shape
  // fails loudly the first time a route uses it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return imported.default as HostOptions
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const dbFlag = readFlag(argv, 'db')
  const dbPath = resolveDatabasePath(dbFlag === undefined ? {} : { path: dbFlag })
  const port = Number(readFlag(argv, 'port') ?? DEFAULT_PORT)
  const host = readFlag(argv, 'host') ?? '127.0.0.1'
  const uiDir = readFlag(argv, 'ui') ?? DEFAULT_UI_DIR
  const diagnosticsFile = readFlag(argv, 'diagnostics-file')
  const hostModule = readFlag(argv, 'host-module')

  if (!existsSync(join(uiDir, 'index.html'))) {
    throw new Error(
      `no built UI at ${uiDir} — run "pnpm --filter @rharvey/whorl-devtools-ui build" first, or pass --ui`,
    )
  }

  const driver = openDriver({ path: dbPath })
  const server = createDevtoolsServer({
    driver,
    uiDir,
    ...(diagnosticsFile === undefined ? {} : { diagnosticsFile }),
    ...(hostModule === undefined ? {} : { host: await loadHost(hostModule) }),
  })
  await server.listen(port, host)
  console.log(`whorl-serve listening on http://${host}:${port} (db: ${dbPath}, ui: ${uiDir})`)
}

await main()
