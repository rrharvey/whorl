/**
 * The reference storage driver, on `node:sqlite`.
 *
 * A reference driver ships with the framework so most hosts never write one.
 * It is qualified by `@rrharvey/whorl-conformance`, the same kit a third-party
 * driver has to pass.
 *
 * @packageDocumentation
 */

export { DEFAULT_DATABASE_PATH, SqliteDriver, type SqliteDriverOptions } from './driver.js'
