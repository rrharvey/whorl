# @rrharvey/whorl-conformance API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-conformance.md) has the full comments.

- interface `CrashTarget`: What the crash suite needs to know about a driver.
- type `DriverFactory`: Builds a driver over storage no earlier driver in the suite has touched.
- function `readAll(driver: StorageDriver, stream: StreamId, batchSize: number): Promise<LogRecord[]>`: Reads a whole stream by looping until a short batch comes back.
- function `runCrashConformance(name: string, target: CrashTarget): void`: Registers the crash suite.
- function `runDriverConformance(name: string, factory: DriverFactory): void`: Registers the suite.
