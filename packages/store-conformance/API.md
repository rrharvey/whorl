# @rrharvey/whorl-store-conformance API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-store-conformance.md) has the full comments.

- interface `DurableAuditStore`: Where audit records go.
- interface `DurableEvalStore`: Keyed by record id and reader name, so folding the same event twice leaves one row.
- interface `DurableMetricsStore`: Keyed by record id and reader name, so folding the same event twice leaves one row.
- interface `HostRecordStoreFamily`: What a host record store hands the shared tests: a way to open fresh storage and a store on top of it.
- interface `RecordQuery`: The narrowing every record store's `records` takes.
- function `runHostRecordStoreConformance(name: string, family: HostRecordStoreFamily<TStorage>): void`: Registers the shared vitest cases that every host record store must pass.
- function `runStoreConformance(name: string, family: StoreFamily<TDriver>): void`: Registers the suite.
- interface `ScoreRecordQuery`: The narrowing every record store's `records` takes.
- interface `StoreFamily`: One family, as the kit drives it.
