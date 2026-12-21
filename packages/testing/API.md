# @rharvey/whorl-testing API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-testing.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- interface `CrashTarget`: What the crash suite needs to know about a driver.
- type `DriverFactory`: Builds a driver over storage no earlier driver in the suite has touched.
- function `runCrashConformance(name: string, target: CrashTarget): void`: Registers the crash suite.
- function `runDriverConformance(name: string, factory: DriverFactory): void`: Registers the suite.

## @rharvey/whorl-testing/advanced

Advanced. Imported from `@rharvey/whorl-testing/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl-testing/advanced.md) has the full comments.

- function `readAll(driver: StorageDriver, stream: StreamId, batchSize: number): Promise<LogRecord[]>`: Reads a whole stream by looping until a short batch comes back.
- function `wordPdf(word: string): Uint8Array`: A one-page PDF whose only text reads `The secret word is <word>.` Use a word a model could not guess, so a reply that names it proves the model read the document.
- function `wordPng(word: string): Uint8Array`: A PNG of `word` in black block capitals on white.

## @rharvey/whorl-testing/stores

Stable. Imported from `@rharvey/whorl-testing/stores`. The [reference page](../../docs/reference/api/@rharvey/whorl-testing/stores.md) has the full comments.

- interface `DurableAuditStore`: An audit store whose reads return promises, as every durable driver's do.
- interface `DurableEvalStore`: An eval store whose reads return promises, as every durable driver's do.
- interface `DurableMetricsStore`: A metrics store whose reads return promises, as every durable driver's do.
- interface `RecordQuery`: The narrowing every record store's `records` takes.
- function `runStoreConformance(name: string, family: StoreFamily<TDriver>): void`: Registers the suite.
- interface `ScoreRecordQuery`: A query for eval score records, narrowed the way the store kit checks it.
- interface `StoreFamily`: One family, as the kit drives it.

## @rharvey/whorl-testing/stores/advanced

Advanced. Imported from `@rharvey/whorl-testing/stores/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl-testing/stores/advanced.md) has the full comments.

- interface `HostRecordStoreFamily`: What a host record store hands the shared tests: a way to open fresh storage and a store on top of it.
- function `runHostRecordStoreConformance(name: string, family: HostRecordStoreFamily<TStorage>): void`: Registers the shared vitest cases that every host record store must pass.

## @rharvey/whorl-testing/providers

Stable. Imported from `@rharvey/whorl-testing/providers`. The [reference page](../../docs/reference/api/@rharvey/whorl-testing/providers.md) has the full comments.

- interface `ExpectedResponse`: What the adapter should make of a recorded response.
- interface `ExpectedToolCall`: A tool call the response should come to.
- interface `FixtureInput`: A request to record, with the name its fixture goes by.
- interface `ProviderConformanceOptions`: Settings for runProviderConformance.
- type `ProviderFactory`: Builds a provider whose adapter talks through the harness.
- interface `ProviderFixture`: One recorded request and answer.
- function `providerFixtureInputs(model: string): readonly FixtureInput[]`: The standard requests for a model: `text`, `tool-call` and `tool-result`.
- interface `ProviderHarness`: What the kit hands a provider in place of the network, the clock and the timer.
- function `readProviderFixtures(directory: string | URL): readonly ProviderFixture[]`: Reads every `*.json` file in a folder as a fixture, sorted by file name.
- interface `RecordedResponse`: An HTTP response as the provider sent it.
- function `recordProviderFixture(factory: ProviderFactory, name: string, input: RenderInput): Promise<ProviderFixture>`: Sends one real request and returns it as a fixture.
- function `runProviderConformance(name: string, factory: ProviderFactory, options: ProviderConformanceOptions): void`: Registers the provider conformance cases under one `describe` block.
- function `writeProviderFixture(directory: string | URL, fixture: ProviderFixture): string`: Writes a fixture as indented JSON with a trailing newline, the form readProviderFixtures reads back.
