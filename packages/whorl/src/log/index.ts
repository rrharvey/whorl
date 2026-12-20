/**
 * The durable event log: the storage driver interface, and the writer above it.
 *
 * The log is the source of truth, not a side effect of it. Conversation state,
 * audit, metrics, and the client stream are all projections of what is written
 * here. So this package is built first, and it is the one place where a subtle
 * bug breaks everything downstream silently.
 *
 * Nothing on the write side knows what an event means. The writer moves ordered
 * bytes and assigns `seq`; the driver stores them. The projection machinery is
 * the one exception, and it reads an event only far enough to hand it to
 * somebody else's fold — see `projection.ts` for why that belongs here rather
 * than in each reader.
 *
 * @packageDocumentation
 */

export type { ConversationScope, StreamId } from './stream.js'
export { sameStream, streamKey } from './stream.js'

export type {
  AppendHandle,
  BlobRecord,
  Checkpoint,
  ConversationQuery,
  LogRecord,
  OpenOptions,
  OpenedStream,
  StorageDriver,
  VerifiedTail,
} from './driver.js'
export {
  DestroyRacedError,
  StaleEpochError,
  StreamDestroyedError,
  blobHash,
  blobUri,
} from './driver.js'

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

export {
  createProjection,
  ProjectionStoppedError,
  UnreadableRecordError,
  type Projection,
  type ProjectionBatch,
  type ProjectionConfig,
  type ProjectionStore,
  type AsyncStreamFold,
  type StreamFold,
  type StreamStart,
} from './projection.js'

export { readerLag, type ReaderLag, type ReaderLagOptions } from './lag.js'
