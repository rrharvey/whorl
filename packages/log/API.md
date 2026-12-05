# @rrharvey/whorl-log API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-log.md) has the full comments.

- type `Appendable`: What an append writes: the bytes, or a function that makes them from the `seq` this append is about to take.
- interface `AppendHandle`: A stream held open for append, under one epoch.
- type `AppendListener`: Told that a stream is durable through `tailSeq`.
- interface `AsyncStreamFold`: A fold that sometimes has to wait, such as one that reads a blob before it can say what an event comes to.
- function `blobHash(uri: string): `${string}:${string}` | undefined`: The hash back out of a blob uri, or `undefined` for anything that is not one.
- interface `BlobRecord`: Content kept beside the log instead of inside an event, and the hash it is addressed by.
- function `blobUri(hash: `${string}:${string}`): string`: The address of a blob inside its conversation's namespace.
- function `checkDeletionGate(driver: StorageDriver, register: ReaderRegister, scope: ConversationScope, options: DeletionGateOptions): Promise<DeletionGate>`: Asks whether every registered reader has folded this conversation to the end.
- interface `Checkpoint`: How far one reader has folded one stream.
- interface `ConversationQuery`: Which conversations to list, in what order, and how many.
- interface `ConversationScope`: One conversation, and everything stored under it.
- function `createProjection(config: ProjectionConfig<TRecord>): Projection`: Creates a projection from a fold and a store.
- interface `DeletionGate`: Whether a marked conversation may be destroyed yet, and how far each of its streams reached.
- interface `DeletionGateOptions`: How many records to read at a time while checking the gate.
- class `DestroyRacedError`: Thrown when StorageDriver.destroyConversation finds the conversation no longer matches what the caller verified.
- class `LocalLogNotifier`: The in-process implementation, and the default everywhere.
- interface `LogNotifier`: Fan-out for "this stream just grew".
- interface `LogRecord`: One event on its way to disk.
- class `LogWriter`: One writer holds one stream.
- interface `OpenedStream`: What StorageDriver.open hands back.
- interface `OpenOptions`: What a caller can tell the driver when it opens a stream.
- function `openWriter(driver: StorageDriver, stream: StreamId, options?: WriterOptions): Promise<LogWriter>`: Opens a stream and returns a writer positioned after its durable tail.
- interface `Projection`: A reader that folds the log into records in a store and saves its position as it goes.
- interface `ProjectionBatch`: The records one batch of events produced, with the position to save once they are stored.
- interface `ProjectionConfig`: What a projection needs: the driver, the shared hub, its store, its name, and how to fold a stream.
- class `ProjectionStoppedError`: Thrown by Projection.waitFor when the projection stopped before reaching the position asked for.
- interface `ProjectionStore`: Where a projection's records go.
- interface `ReaderBehind`: One reader that has not folded one stream to the end yet.
- function `readerLag(driver: StorageDriver, reader: string, stream: StreamId, options: ReaderLagOptions): Promise<ReaderLag>`: Reads one reader's position on one stream, and how far that is from the end.
- interface `ReaderLag`: How far one reader is behind on one stream.
- interface `ReaderLagOptions`: How many records to read at a time while measuring lag.
- type `ReaderRegister`: Which readers destruction waits for.
- interface `ReaderRegistration`: A reader a deletion waits for, by the name it saves its position under.
- type `ReaderState`: Whether a reader's position holds up destruction.
- function `sameStream(a: StreamId, b: StreamId): boolean`: True when both name the same stream.
- class `StaleEpochError`: Thrown when a write arrives under a superseded epoch.
- interface `StorageDriver`: Where the log lives.
- class `StreamDestroyedError`: Thrown by StorageDriver.open for a stream whose conversation was destroyed.
- type `StreamEndReason`: Why a subscription stopped without its owner closing it.
- interface `StreamFold`: One stream's fold.
- class `StreamHub`: Follows streams for many subscribers at once.
- interface `StreamHubOptions`: How the hub batches reads and how often it polls as a backstop.
- type `StreamId`: Run-scoped events already carry `conversationId`, so a run's stream is named by both together.
- function `streamKey(stream: StreamId): string`: A stable string for one stream, for drivers that key rows or name files by it.
- interface `StreamStart`: What a fold is told about the stream it is about to read.
- interface `StreamSubscription`: One subscriber's hold on a stream.
- function `streamTail(driver: StorageDriver, stream: StreamId, batchSize: number): Promise<number>`: The highest `seq` a stream holds, found by reading forward rather than by opening it.
- interface `SubscribeOptions`: Where a subscriber starts, and the callbacks that receive records and errors.
- class `UnreadableRecordError`: A record the fold refused, and the position it stopped at.
- interface `VerifiedTail`: How far a stream reached when the caller checked it, on the way into StorageDriver.destroyConversation.
- interface `WriterOptions`: What openWriter takes beyond what the driver's `open` understands.
