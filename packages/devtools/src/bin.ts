#!/usr/bin/env node
/**
 * The framework's own `whorl` bin: `runCli` with no host, so `verify` and
 * `replay` report that they need one rather than reaching for a provider
 * package this package does not depend on. An application that wants those
 * wired up writes its own bin importing `runCli` with its own `HostOptions`.
 */

import { runCli } from './cli.js'

const result = await runCli(process.argv.slice(2))
process.stdout.write(result.stdout)
process.exitCode = result.exitCode
