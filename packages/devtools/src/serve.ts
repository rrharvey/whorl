#!/usr/bin/env node
/**
 * `whorl-dev`: boots `createDevtoolsServer` against a real database and a
 * built UI directory. Nothing else in this package starts a long-running
 * process. `bin.ts`/`runCli` is JSON-in/JSON-out and exits.
 *
 * It is a tool for one developer on one machine. It reads the database
 * directly, checks no caller's identity, and runs one agent. A host that
 * serves real users mounts `createHttpHost` from `@rrharvey/whorl-http`
 * instead. The command was called `whorl-serve` before 1.0.0. That name
 * suggested it was how an agent gets served, so it was renamed.
 *
 * Ships with no `host` by default, the same posture `cli.ts` already takes:
 * this package imports no provider package, so `/runs/:id/verify` and
 * `/replay` 501 until one is wired in. Two ways to close that gap without
 * this file importing a provider itself:
 *
 * - `--host-module <path>` dynamically `import()`s a file whose default
 *   export is a `HostOptions` value.
 * - `--config <path>` (default: `./devtools.local.mjs`, loaded only if it
 *   exists) dynamically `import()`s a file whose default export is a
 *   `ServeConfig` — `db`/`port`/`bindAddress`/`uiDir`/`diagnosticsFile`/`prices`/`hostRecords`
 *   alongside `hostOptions`, so one gitignored file holds everything a
 *   local run needs. Both files are checked when they load, and any field
 *   `whorl-dev` would not use stops it with the field named. CLI flags win over the config file when both are
 *   given. `db`/`uiDir`/`diagnosticsFile` inside the config resolve
 *   relative to the config file's own directory, not the caller's cwd, so
 *   its author can write paths that mean what they look like they mean
 *   regardless of where `whorl-dev` is invoked from.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDriver, resolveDatabasePath } from './db.js'
import { createDevtoolsServer } from './server.js'
import type { HostOptions } from './host.js'
import { checkHostOptions, checkServeConfig, type ServeConfig } from './serve-config.js'
import { DEVTOOLS_UI_PACKAGE, findUiDir } from './ui-dir.js'

export type { ServeConfig }

const DEFAULT_PORT = 4319
const DEFAULT_CONFIG_PATH = './devtools.local.mjs'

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

async function importDefault(path: string): Promise<unknown> {
  const imported: unknown = await import(pathToFileURL(resolve(process.cwd(), path)).href)
  if (!hasDefaultExport(imported) || imported.default === undefined) {
    throw new Error(`${path} has no default export`)
  }
  return imported.default
}

async function loadHost(modulePath: string): Promise<HostOptions> {
  return checkHostOptions(await importDefault(modulePath), modulePath)
}

async function loadConfig(configPath: string): Promise<ServeConfig> {
  return checkServeConfig(await importDefault(configPath), configPath)
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)

  const configFlag = readFlag(argv, 'config')
  const configPath = configFlag ?? DEFAULT_CONFIG_PATH
  const configExists = existsSync(resolve(process.cwd(), configPath))
  if (configFlag !== undefined && !configExists) {
    throw new Error(`no config at ${configPath}`)
  }
  const config = configExists ? await loadConfig(configPath) : {}
  const configDir = dirname(resolve(process.cwd(), configPath))
  const relativeToConfig = (path: string): string => resolve(configDir, path)

  const dbFlag = readFlag(argv, 'db')
  const dbPath =
    dbFlag !== undefined
      ? resolveDatabasePath({ path: dbFlag })
      : config.db !== undefined
        ? relativeToConfig(config.db)
        : resolveDatabasePath()
  const port = Number(readFlag(argv, 'port') ?? config.port ?? DEFAULT_PORT)
  const host = readFlag(argv, 'host') ?? config.bindAddress ?? '127.0.0.1'
  // With no `--ui` and no `uiDir` in the config, `findUiDir` looks beside this
  // package first and then in the host project the config file sits in.
  const uiDirFlag = readFlag(argv, 'ui')
  const uiDir =
    uiDirFlag ??
    (config.uiDir === undefined ? findUiDir(configDir) : relativeToConfig(config.uiDir))
  const diagnosticsFileFlag = readFlag(argv, 'diagnostics-file')
  const diagnosticsFile =
    diagnosticsFileFlag ??
    (config.diagnosticsFile === undefined ? undefined : relativeToConfig(config.diagnosticsFile))
  const hostModule = readFlag(argv, 'host-module')

  if (uiDir === undefined) {
    throw new Error(
      `no built UI found — install ${DEVTOOLS_UI_PACKAGE} in your project, run "pnpm --filter ${DEVTOOLS_UI_PACKAGE} build" in a whorl clone, or pass --ui`,
    )
  }
  if (!existsSync(join(uiDir, 'index.html'))) {
    throw new Error(`no built UI at ${uiDir} — check --ui or the config's uiDir`)
  }

  const hostOptions = hostModule !== undefined ? await loadHost(hostModule) : config.hostOptions

  const driver = openDriver({ path: dbPath })
  const server = createDevtoolsServer({
    driver,
    uiDir,
    ...(diagnosticsFile === undefined ? {} : { diagnosticsFile }),
    ...(hostOptions === undefined ? {} : { host: hostOptions }),
    ...(config.prices === undefined ? {} : { prices: config.prices }),
    ...(config.hostRecords === undefined ? {} : { hostRecords: config.hostRecords }),
  })
  await server.listen(port, host)
  console.log(
    `whorl-dev listening on http://${host}:${port} (db: ${dbPath}, ui: ${uiDir}${configExists ? `, config: ${configPath}` : ''})`,
  )
}

await main()
