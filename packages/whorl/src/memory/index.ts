/**
 * An in-memory storage driver.
 *
 * No disk, no dependencies, and it implements `watch` — so it is both the
 * quickest way to run the framework in tests and examples, and the proof that
 * a second driver can satisfy the whole storage contract.
 *
 * @packageDocumentation
 */

export { MemoryDriver } from './driver.js'
