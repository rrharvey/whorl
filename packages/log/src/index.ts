/**
 * The durable event log: the storage driver interface, and the writer above it.
 *
 * The log is the source of truth, not a side effect of it. Conversation state,
 * audit, metrics, and the client stream are all projections of what is written
 * here. So this package is built first, and it is the one place where a subtle
 * bug breaks everything downstream silently.
 *
 * Nothing here knows what an event means. The writer moves ordered bytes and
 * assigns `seq`; the driver stores them.
 */

export type { ConversationScope, StreamId } from './stream.js'
export { sameStream, streamKey } from './stream.js'

export type {
  AppendHandle,
  Checkpoint,
  ConversationQuery,
  LogRecord,
  OpenOptions,
  OpenedStream,
  StorageDriver,
  VerifiedTail,
} from './driver.js'
export { DestroyRacedError, StaleEpochError, StreamDestroyedError } from './driver.js'

export {
  checkDeletionGate,
  streamTail,
  type DeletionGate,
  type DeletionGateOptions,
  type ReaderBehind,
  type ReaderRegister,
  type ReaderRegistration,
  type ReaderState,
} from './gate.js'

export { LogWriter, openWriter, type Appendable, type WriterOptions } from './writer.js'

export type { AppendListener, LogNotifier } from './notifier.js'
export { LocalLogNotifier } from './notifier.js'

export type {
  StreamEndReason,
  StreamHubOptions,
  StreamSubscription,
  SubscribeOptions,
} from './hub.js'
export { StreamHub } from './hub.js'
