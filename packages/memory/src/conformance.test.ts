import { runDriverConformance } from '@rharvey/whorl-conformance'
import { MemoryDriver } from './driver.js'

// The whole kit, against the in-memory driver — including the `watch` tests,
// which the reference SQLite driver skips. Two drivers, one contract.
runDriverConformance('memory', () => new MemoryDriver())
