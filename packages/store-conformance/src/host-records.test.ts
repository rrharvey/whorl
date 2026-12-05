/**
 * The host record cases, against the memory store `@rrharvey/whorl-metrics`
 * ships. They run here so the metrics package needs no dependency on this kit.
 *
 * A memory store has no restart to survive. Opening the same storage hands back
 * the same store, so the restart case checks only that nothing was lost in
 * between.
 */

import { MemoryHostRecordStore } from '@rrharvey/whorl-metrics'
import { runHostRecordStoreConformance } from './host-records.js'

runHostRecordStoreConformance<MemoryHostRecordStore>('memory', {
  fresh: () => {
    const store = new MemoryHostRecordStore()
    return Promise.resolve(() => Promise.resolve(store))
  },
  open: (store) => Promise.resolve(store),
})
