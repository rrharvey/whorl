import { runDriverConformance } from './index.js'
import { MemoryDriver } from '@rrharvey/whorl/memory'

// The whole kit, against the in-memory driver — including the `watch` tests,
// which the reference SQLite driver skips. Two drivers, one contract.
runDriverConformance('memory', () => new MemoryDriver())
