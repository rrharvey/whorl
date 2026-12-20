/**
 * Loads the config file `whorl-dev --config` and `whorl --config` both read.
 *
 * It lives apart from `serve.ts` because that file starts a server as soon as
 * it is imported. The CLI needs the same loader without the server.
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ConfigHostOptions } from './host.js'
import { checkHostOptions, checkServeConfig, type ServeConfig } from './serve-config.js'

function hasDefaultExport(module: unknown): module is { default: unknown } {
  return typeof module === 'object' && module !== null && 'default' in module
}

/** Imports a file, resolved against the working directory, and answers with its default export. */
export async function importDefault(path: string): Promise<unknown> {
  const imported: unknown = await import(pathToFileURL(resolve(process.cwd(), path)).href)
  if (!hasDefaultExport(imported) || imported.default === undefined) {
    throw new Error(`${path} has no default export`)
  }
  return imported.default
}

/** Imports a `--host-module` file and checks its default export. */
export async function loadHost(modulePath: string): Promise<ConfigHostOptions> {
  return checkHostOptions(await importDefault(modulePath), modulePath)
}

/** Imports a `--config` file and checks its default export. */
export async function loadConfig(configPath: string): Promise<ServeConfig> {
  return checkServeConfig(await importDefault(configPath), configPath)
}

/** The config names `whorl-dev` looks for when no `--config` is given, in order. */
export const DEFAULT_CONFIG_NAMES = [
  'whorl.config.ts',
  'whorl.config.mjs',
  'whorl.config.js',
] as const

/** The default name before 1.25.0, named in the error that asks for a rename. */
const OLD_CONFIG_NAME = 'devtools.local.mjs'

/**
 * The config `whorl-dev` loads: the `--config` path, which must exist, or
 * the first default name in `cwd`. Answers `undefined` when there is none.
 */
export function findConfigPath(configFlag: string | undefined, cwd: string): string | undefined {
  if (configFlag !== undefined) {
    if (!existsSync(resolve(cwd, configFlag))) throw new Error(`no config at ${configFlag}`)
    return configFlag
  }
  const found = DEFAULT_CONFIG_NAMES.find((name) => existsSync(resolve(cwd, name)))
  if (found === undefined && existsSync(resolve(cwd, OLD_CONFIG_NAME))) {
    // Starting with no config would run no agent and say nothing about why.
    throw new Error(`rename ${OLD_CONFIG_NAME} to whorl.config.mjs, the name whorl-dev looks for`)
  }
  return found === undefined ? undefined : `./${found}`
}
