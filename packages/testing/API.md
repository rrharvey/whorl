# @rrharvey/whorl-testing API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-testing.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- interface `CrashTarget`: What the crash suite needs to know about a driver.
- type `DriverFactory`: Builds a driver over storage no earlier driver in the suite has touched.
- function `runCrashConformance(name: string, target: CrashTarget): void`: Registers the crash suite.
- function `runDriverConformance(name: string, factory: DriverFactory): void`: Registers the suite.

## @rrharvey/whorl-testing/advanced

Advanced. Imported from `@rrharvey/whorl-testing/advanced`. The [reference page](../../docs/reference/api/@rrharvey/whorl-testing/advanced.md) has the full comments.

- function `readAll(driver: StorageDriver, stream: StreamId, batchSize: number): Promise<LogRecord[]>`: Reads a whole stream by looping until a short batch comes back.

## @rrharvey/whorl-testing/stores

Stable. Imported from `@rrharvey/whorl-testing/stores`. The [reference page](../../docs/reference/api/@rrharvey/whorl-testing/stores.md) has the full comments.

- interface `DurableAuditStore`: An audit store whose reads return promises, as every durable driver's do.
- interface `DurableEvalStore`: An eval store whose reads return promises, as every durable driver's do.
- interface `DurableMetricsStore`: A metrics store whose reads return promises, as every durable driver's do.
- interface `RecordQuery`: The narrowing every record store's `records` takes.
- function `runStoreConformance(name: string, family: StoreFamily<TDriver>): void`: Registers the suite.
- interface `ScoreRecordQuery`: A query for eval score records, narrowed the way the store kit checks it.
- interface `StoreFamily`: One family, as the kit drives it.

## @rrharvey/whorl-testing/stores/advanced

Advanced. Imported from `@rrharvey/whorl-testing/stores/advanced`. The [reference page](../../docs/reference/api/@rrharvey/whorl-testing/stores/advanced.md) has the full comments.

- interface `HostRecordStoreFamily`: What a host record store hands the shared tests: a way to open fresh storage and a store on top of it.
- function `runHostRecordStoreConformance(name: string, family: HostRecordStoreFamily<TStorage>): void`: Registers the shared vitest cases that every host record store must pass.
