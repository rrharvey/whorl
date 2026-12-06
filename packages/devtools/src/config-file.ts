/**
 * Loads the config file `whorl-dev --config` and `whorl --config` both read.
 *
 * It lives apart from `serve.ts` because that file starts a server as soon as
 * it is imported. The CLI needs the same loader without the server.
 */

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
