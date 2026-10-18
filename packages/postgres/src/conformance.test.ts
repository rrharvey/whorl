import { runDriverConformance } from '@rrharvey/whorl-conformance'
import { describe } from 'vitest'
import { dropSchemasAfterAll, freshDriver, POSTGRES_URL } from './postgres.test-support.js'

// The whole kit, against Postgres, with a fresh schema for every case. Skipped
// without `WHORL_POSTGRES_URL`, which `pnpm test:postgres` sets.
describe.skipIf(POSTGRES_URL === undefined)('postgres', () => {
  runDriverConformance('postgres', freshDriver)
})

dropSchemasAfterAll()
