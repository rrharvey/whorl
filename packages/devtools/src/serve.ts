#!/usr/bin/env node
/**
 * `whorl-dev`: boots `createDevtoolsServer` against a real database and a
 * built UI directory. Nothing else in this package starts a long-running
 * process. `bin.ts`/`runCli` is JSON-in/JSON-out and exits.
 *
 * It is a tool for one developer on one machine. It reads the database
 * directly, checks no caller's identity, and runs the agents of one config. A host that
 * serves real users mounts `createHttpHost` from `@rharvey/whorl/http`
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
 * - `--config <path>` (default: the first of `whorl.config.ts`,
 *   `whorl.config.mjs` and `whorl.config.js` in the current folder, loaded
 *   only if one exists) dynamically `import()`s a file whose default export is a
 *   `ServeConfig` — `db`/`port`/`bindAddress`/`uiDir`/`diagnosticsFile`/`prices`/`hostRecords`/`hostRecorder`/`readers`
 *   alongside `hostOptions`, or `agents` for several agents, so one gitignored file holds everything a
 *   local run needs. Both files are checked when they load, and any field
 *   `whorl-dev` would not use stops it with the field named. CLI flags win over the config file when both are
 *   given. `db`/`uiDir`/`diagnosticsFile` inside the config resolve
 *   relative to the config file's own directory, not the caller's cwd, so
 *   its author can write paths that mean what they look like they mean
 *   regardless of where `whorl-dev` is invoked from.
 *
 * While it runs it prints a line for each turn, model call and tool call.
 * `--quiet` keeps only what went wrong.
 *
 * A host without a `secretHashKey` gets the key from `<database>.secret-key`,
 * beside whichever database `--db` or the config's `db` resolved to. The
 * first run generates that file.
 *
 * At start it warns when a hook, resolver, guardrail or hand-labeled prompt
 * changed but kept its version. `<database>.versions.json` holds what it saw
 * last time.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { openDriver, resolveDatabasePath } from './db.js'
import { servedAgents } from './agents.js'
import type { AgentsHostOptions, HostOptions } from './host.js'
import { hostRecordErasers, hostRecordsFrom } from './host-records.js'
import { createDevtoolsServer } from './server.js'
import { findConfigPath, loadConfig, loadHost } from './config-file.js'
import { configuredHost, type ServeConfig } from './serve-config.js'
import { loadOrCreateSecretKeyFile } from './secret-key.js'
import { terminalLog } from './terminal.js'
import { findUiDir } from './ui-dir.js'
import { checkVersions } from './version-check.js'

export type { ServeConfig }

const DEFAULT_PORT = 4319

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return undefined
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`--${name} needs a value`)
  }
  return value
}

/** The startup lines that say what runs: one agent and its model, or a line for each of several. */
function agentLines(
  host: HostOptions | AgentsHostOptions,
  agents: readonly HostOptions[],
): readonly string[] {
  if (!('agents' in host)) {
    return [
      ...(host.agent === undefined ? [] : [`  agent   ${host.agent}`]),
      `  model   ${host.model}`,
    ]
  }
  return agents.map(
    (agent, index) => `  ${index === 0 ? 'agents' : '      '}  ${agent.agent} (${agent.model})`,
  )
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)

  const configPath = findConfigPath(readFlag(argv, 'config'), process.cwd())
  const config = configPath === undefined ? {} : await loadConfig(configPath)
  const configDir = dirname(resolve(process.cwd(), configPath ?? '.'))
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
  // With no `--ui` and no `uiDir` in the config, the UI this package carries.
  const uiDirFlag = readFlag(argv, 'ui')
  const uiDir =
    uiDirFlag ?? (config.uiDir === undefined ? findUiDir() : relativeToConfig(config.uiDir))
  const diagnosticsFileFlag = readFlag(argv, 'diagnostics-file')
  const diagnosticsFile =
    diagnosticsFileFlag ??
    (config.diagnosticsFile === undefined ? undefined : relativeToConfig(config.diagnosticsFile))
  const hostModule = readFlag(argv, 'host-module')

  if (uiDir === undefined) {
    throw new Error(
      'no built UI found — run "pnpm --filter @rharvey/whorl-devtools build:ui" in a whorl clone, or pass --ui',
    )
  }
  if (!existsSync(join(uiDir, 'index.html'))) {
    throw new Error(`no built UI at ${uiDir} — check --ui or the config's uiDir`)
  }

  // `--host-module` holds one agent, and stands in for whatever the config runs.
  const configured = hostModule !== undefined ? await loadHost(hostModule) : configuredHost(config)
  const databaseExisted = dbPath !== ':memory:' && existsSync(dbPath)
  let hostOptions: HostOptions | AgentsHostOptions | undefined
  if (configured !== undefined) {
    const { secretHashKey, ...runConfig } = configured
    hostOptions = {
      ...runConfig,
      secretHashKey:
        secretHashKey ??
        loadOrCreateSecretKeyFile(dbPath, {
          databaseExisted,
          // The config's `db` read from the folder whorl-dev started in. A key
          // left there with no database beside it belongs to this log.
          ...(dbFlag === undefined && config.db !== undefined
            ? { strayKeyDbPath: resolve(process.cwd(), config.db) }
            : {}),
        }),
    }
  }

  // Checked before the database opens, so a bad config leaves no file behind.
  const agents = hostOptions === undefined ? [] : [...servedAgents(hostOptions).byName.values()]

  const driver = openDriver({ path: dbPath })
  // The config loaded before the database opened, so a recorder it created
  // without a store gets the SQLite one only now.
  const hostRecords = hostRecordsFrom(config, driver)
  const log = terminalLog({ quiet: argv.includes('--quiet') })
  const server = createDevtoolsServer({
    driver,
    uiDir,
    ...(diagnosticsFile === undefined ? {} : { diagnosticsFile }),
    ...(hostOptions === undefined ? {} : { host: hostOptions }),
    ...(config.prices === undefined ? {} : { prices: config.prices }),
    ...(hostRecords === undefined ? {} : { hostRecords }),
    ...(config.readers === undefined ? {} : { readers: config.readers }),
    ...(config.renderers === undefined ? {} : { renderers: config.renderers }),
    erasers: hostRecordErasers(config),
    log,
  })
  await server.listen(port, host)
  console.log(
    [
      `whorl-dev listening on http://${host}:${port}`,
      ...(hostOptions === undefined
        ? ['  agent   none, so the UI only reads. Add a whorl.config.ts to chat']
        : agentLines(hostOptions, agents)),
      `  db      ${dbPath}`,
      ...(configPath === undefined ? [] : [`  config  ${configPath}`]),
      ...(uiDirFlag === undefined && config.uiDir === undefined ? [] : [`  ui      ${uiDir}`]),
      '',
    ].join('\n'),
  )
  for (const text of checkVersions(dbPath, ...agents)) {
    log({ at: Date.now(), level: 'warn', text })
  }
}

await main()
