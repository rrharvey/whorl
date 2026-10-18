import { runDriverConformance } from '@rrharvey/whorl-conformance'
import { SqliteDriver } from './driver.js'

// The whole kit, against the reference driver. `:memory:` gives each case a
// database nothing else has touched. Durability across a real process death is
// what `crash.test.ts` covers, because that needs a file.
runDriverConformance('node:sqlite', () => new SqliteDriver({ path: ':memory:' }))
