/**
 * The advanced exports that go with `@rrharvey/whorl/log`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { streamKey } from './stream.js'
export { blobHash, blobUri } from './driver.js'
export { openWriter } from './writer.js'
export { UnreadableRecordError, type StreamFold, type StreamStart } from './projection.js'
export { migrationsToRun, type SchemaMigration } from './migration.js'
