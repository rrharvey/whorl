/**
 * How far behind a reader is.
 *
 * The implementation moved to `packages/log` when metrics became a second
 * reader that needs the same number. It never knew anything about auditing —
 * it takes a driver, a reader name, and a stream — and it belongs beside the
 * deletion gate, which is the thing lag exists to keep honest.
 */

export { readerLag, type ReaderLag, type ReaderLagOptions } from '@rrharvey/whorl-log'
