# Recording a tool's outside calls

<!-- covers: packages/metrics/src/host-record.ts packages/metrics/src/host-recorder.ts packages/metrics/src/host-cost.ts packages/sqlite-stores/src/host-records.ts packages/postgres-stores/src/host-records.ts -->

A tool handler often calls services whorl never sees, such as a paid forecast search, an
embedding API or a small model that writes a summary. Whorl records only what the [run](./glossary.md#run)
observes, so those calls stay out of the [log](./glossary.md#log). A [host](./glossary.md#host) that keeps its own table of them
hands the dev tools a `hostRecords` provider, and the [run report](./glossary.md#run-report) nests each row under the
tool call that made it. A host with no table of its own can use the recorder whorl ships
instead.

`createHostRecorder` in `whorl-metrics` builds the recorder. A handler wraps each outside
call in `recorder.record`, which times the call, notes whether it finished or threw, and
writes one [host record](./glossary.md#host-record) keyed on the run and the tool call. Inside the call, the handler
reports its cost the way the service bills: token counts for a model, a quantity for a
metered service, or a dollar amount the service already stated. The [price sheet](./glossary.md#price-sheet) prices
the first two when the report is read, so a corrected price reprices every old record.

The rows go in a store beside the log. The recorder keeps them in memory until it is
given a store. `whorl-dev` gives it the SQLite store in its own database, and a host on
Postgres passes the Postgres store when it creates the recorder. A store that fails never
fails the tool. A host that destroys a [conversation](./glossary.md#conversation) hands
the recorder's `erase` to the destroy step, so its rows go with the conversation.

## Recording a call

A weather tool that makes three outside calls in one handler:

<!-- docs-check setup
declare const embeddings: { embed(text: string): Promise<{ vector: number[]; usage: { inputTokens: number; outputTokens: number } }> }
declare const forecasts: { search(place: string): Promise<string[]> }
declare function summarize(hits: string[]): string
-->

```ts
import { createHostRecorder, tool } from '@rrharvey/whorl-agent'

const recorder = createHostRecorder()

const weather = tool({
  name: 'weather',
  description: 'Looks up the forecast for a place.',
  inputSchema: { type: 'object', properties: { place: { type: 'string' } } },
  run: async (args, context) => {
    const place = String(args.place)
    await recorder.record(
      context,
      { kind: 'embedding', label: 'embed the place' },
      async (item) => {
        const reply = await embeddings.embed(place)
        item.modelUsage({ providerId: 'acme', model: 'embed-1' }, reply.usage)
        return reply.vector
      },
    )
    const found = await recorder.record(
      context,
      { kind: 'search', label: 'forecast search' },
      async (item) => {
        const hits = await forecasts.search(place)
        item.spend('forecast-query', 1)
        item.facts({ results: hits.length })
        return hits
      },
    )
    // ...a third `record` for the map tile, whose price the map service states
    return summarize(found)
  },
})
```

`record` hands back whatever the work returned, so wrapping a call changes nothing about
the handler's own logic. A throw is recorded as `failed` and thrown again. The handler
passes its own `context` as it is. The recorder copies only `scope`, `runId`, `stepIndex` and `toolCallId` from it,
so the [principal](./glossary.md#principal) and the conversation path never land in a row.
A reply check's input and a [hook](./glossary.md#hook)'s context work the same way.

`kind` is any short word the host picks, and `label` is the line the report shows. The
recorder is not tied to model calls. A record carries whichever cost shape fits how the
outside service bills:

| How the service bills                                   | What the handler calls                                                       | How the report prices it                                        |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Per token, such as a chat model or an embedding service | `item.modelUsage(model, usage)`. An embedding call reports `outputTokens: 0` | The price sheet's per-million rates for that provider and model |
| Per request or per unit, such as a search per query     | `item.spend(meter, quantity)`, once for each meter                           | The price sheet's per-unit rate for that meter                  |
| A flat amount the service already stated                | `item.costUsd(amount)`                                                       | Taken as stated                                                 |
| Nothing the host can state                              | none of the three                                                            | The record shows its time and reads as uncosted                 |

Repeated calls add up. A record holds one model, so naming a second model throws, and so
does a negative quantity.

`item.facts` adds short values shown beside the row, such as a result count.
`item.payload` keeps a request and response to show as JSON. The recorder drops payloads
unless it was created with `keepPayloads: true`, because a body can hold a secret or a
user's words. Anything the work reports after it ended is ignored.

`examples/recorded-tool` runs this tool in `whorl-dev` with a scripted model and no API
key. Its README lists the commands.

## How the report prices a record

The report prices each record with the price sheet `whorl-dev` was given, through
`priceHostRecord` ([`metrics.md`](./metrics.md)). [`run-report.md`](./run-report.md)
shows where each record sits in the report. Three rules decide the figure:

- **The price sheet wins over a stated amount.** A record with both token counts and a
  `costUsd` is priced from its counts when the sheet has every rate. A sheet can be corrected
  later, and a stated amount cannot.
- **One missing rate refuses the whole record.** A record the sheet cannot fully price
  falls back to its `costUsd`. With none, it counts as unpriced, and the run's total
  becomes a floor.
- **A stated amount joins a total only under a USD sheet.** `costUsd` is in US dollars.
  The report never converts currencies, so under a sheet in another currency the stated
  amount is listed apart from the total.

A handler records only the calls Whorl cannot see. The report flags a costed record whose
time holds a run Whorl started beneath the tool, because Whorl already counts that run's
model calls.

## Where the rows go

A recorder created without a store keeps its rows in a `MemoryHostRecordStore`. That
suits a test, and the rows go when the process does. Three stores keep them for longer,
and all three pass the same shared cases in `whorl-store-conformance`:

| Store                     | Package                 | Opened with                                  |
| ------------------------- | ----------------------- | -------------------------------------------- |
| `MemoryHostRecordStore`   | `whorl-metrics`         | `new MemoryHostRecordStore()`                |
| `SqliteHostRecordStore`   | `whorl-sqlite-stores`   | `new SqliteHostRecordStore(sqliteDriver)`    |
| `PostgresHostRecordStore` | `whorl-postgres-stores` | `await PostgresHostRecordStore.open(driver)` |

Under `whorl-dev`, the config creates the recorder without a store and names it as
`hostRecorder`. Once the database is open, `whorl-dev` calls `recorder.bind` with a
`SqliteHostRecordStore` over it. `whorl --config` does the same, so `whorl runs report`
reads the rows a `whorl-dev` session wrote.

A host on Postgres opens the store itself and passes it in:

<!-- docs-check setup
import type { PostgresDriver } from '@rrharvey/whorl-postgres'
declare const driver: PostgresDriver
-->

```ts
import { createHostRecorder } from '@rrharvey/whorl-metrics'
import { PostgresHostRecordStore } from '@rrharvey/whorl-postgres-stores'

const recorder = createHostRecorder({ store: await PostgresHostRecordStore.open(driver) })
```

`bind` throws for a recorder created with a store, and for one that has already written a
row. `recorder.canBind` says whether a call would succeed.

Each durable store keeps one table, `host_records`, keyed on [tenant](./glossary.md#tenant), conversation and the
record's id. The run id has its own column, because a reader asks for the rows of a set
of runs. The rest of the record is JSON. Each store creates its table if it is missing.

A host that keeps its own table needs none of this. It passes `hostRecords` as before,
and the report reads its rows the same way ([`devtools.md`](./devtools.md)).

## Two writes, and a store that fails

The recorder writes each record twice. A `running` row goes in before the work starts.
A process that crashes mid-call then still leaves a row saying the money may have been
spent. The final row replaces it when the work ends, with the end time, the outcome and
the line items. Both writes are awaited. A reader that wakes on the tool call's closing
[event](./glossary.md#event) therefore finds the final row.

A store that fails never fails the tool. The recorder hands the error to `onError` and
carries on, and the work's own answer comes back as usual. `onError` defaults to
`console.error`. A missing record costs a line in a report, and a failed tool would cost the user their
answer.

A failed record holds its outcome and nothing the thrown error said. An error message can
quote the request it failed on, and a row is no place for a credential.

## One clock

The recorder stamps times with `Date.now` unless it is given `now`. An event's `ts` comes
from the same kind of clock, so a record's time lines up with its tool call's. A host
that passes its own clock to a [turn](./glossary.md#turn) passes the same one to the recorder. The report clips
a record's time to its run, so a clock that drifts never adds time the run did not take.

## Erasing a conversation's records

A host record can hold content in its label, its facts and a kept payload, so it has to
go when its conversation is destroyed. `destroyMarkedConversation` removes the
conversation's streams and [blobs](./glossary.md#blob), then calls each eraser it was
given. Pass the recorder's `erase` as one:

<!-- docs-check setup
import { destroyMarkedConversation } from '@rrharvey/whorl-conversation'
import type { HostRecorder } from '@rrharvey/whorl-metrics'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
declare const driver: StorageDriver
declare const recorder: HostRecorder
declare const scope: ConversationScope
-->

```ts
const outcome = await destroyMarkedConversation({
  driver,
  register: [{ reader: 'metrics' }],
  scope,
  erasers: [{ name: 'host-records', erase: (gone) => recorder.erase(gone) }],
})
```

The outcome's `erased` lists how many rows each eraser removed, or the error one threw.
An eraser that fails does not stop the others. Calling the destroy step again for a
conversation that is already gone runs the erasers again, so a retry removes what a
failed one left. `whorl-dev` passes the recorder's `erase` on its own.
[`deleting-a-conversation.md`](./deleting-a-conversation.md) covers the destroy step.

## Open issues

- Reasoning tokens and vendor-run tool counts ([#45](https://github.com/rrharvey/whorl/issues/45))
- A run id for [slot](./glossary.md#slot) [resolvers](./glossary.md#resolver) ([#163](https://github.com/rrharvey/whorl/issues/163))
