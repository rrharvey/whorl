# Recording a tool's outside calls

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
fails the tool. Whorl's destroy step does not reach these rows, so a host that destroys
a [conversation](./glossary.md#conversation) calls `recorder.erase` for it too.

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
passes its own `context` as it is. A tool's context, a reply check's input and a [hook](./glossary.md#hook)'s
context each hold the `scope`, `runId` and `stepIndex` the recorder reads, and a tool's
context also holds the `toolCallId`. The recorder copies those four fields and nothing
else, so the [principal](./glossary.md#principal) and the conversation path never land in a row.

`kind` is any short word the host picks, and `label` is the line the report shows. The
recorder is not tied to model calls. A record carries whichever cost shape fits how the
outside service bills:

| How the service bills                                   | What the handler calls                                                       | How the report prices it                                        |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Per token, such as a chat model or an embedding service | `item.modelUsage(model, usage)`. An embedding call reports `outputTokens: 0` | The price sheet's per-million rates for that provider and model |
| Per request or per unit, such as a search per query     | `item.spend(meter, quantity)`, once for each meter                           | The price sheet's per-unit rate for that meter                  |
| A flat amount the service already stated                | `item.costUsd(amount)`                                                       | Taken as stated                                                 |
| Nothing the host can state                              | none of the three                                                            | The record shows its time and reads as uncosted                 |

Calls that name the same meter add up, and so do repeated `costUsd` calls. Two
`modelUsage` calls for the same model add their token counts. A record holds one model,
so naming a second model throws, and the handler records that call in a record of its
own. A negative or non-finite quantity throws too, because no service bills a negative
amount.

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
  `costUsd` is priced from its counts when the sheet has every rate. The sheet can be
  corrected and re-run, and a stated amount cannot.
- **One missing rate refuses the whole record.** A record the sheet cannot fully price
  falls back to its `costUsd`. With none, it counts as unpriced, and the run's total
  becomes a floor. Pricing the half the sheet knows would give a number that looks whole
  and is not.
- **A stated amount joins a total only under a USD sheet.** `costUsd` is in US dollars.
  The report never converts currencies, so under a sheet in another currency the stated
  amount is listed apart from the total.

The report flags a costed record whose time holds a run whorl started beneath the tool,
such as a sub-agent. Whorl already counts that run's model calls, so recording them again
would count them twice. A handler records only the calls whorl cannot see.

## Where the rows go

A recorder created without a store keeps its rows in a `MemoryHostRecordStore`. That
suits a test, and the rows go when the process does. Three stores keep them for longer,
and all three pass the same shared cases in `whorl-store-conformance`:

| Store                     | Package                 | Opened with                                  |
| ------------------------- | ----------------------- | -------------------------------------------- |
| `MemoryHostRecordStore`   | `whorl-metrics`         | `new MemoryHostRecordStore()`                |
| `SqliteHostRecordStore`   | `whorl-sqlite-stores`   | `new SqliteHostRecordStore(sqliteDriver)`    |
| `PostgresHostRecordStore` | `whorl-postgres-stores` | `await PostgresHostRecordStore.open(driver)` |

`whorl-dev` loads its config before it opens the database, and a SQLite store needs the
open driver. So the config creates the recorder without a store and names it as
`hostRecorder`. Once the database is open, `whorl-dev` calls `recorder.bind` with a
`SqliteHostRecordStore` over it. `whorl --config` binds the same store the same way, so
`whorl runs report` reads the rows a `whorl-dev` session wrote. A `hostRecords` provider
in the same config wins over the recorder's rows. The recorder is still bound, because
its tools write to it either way.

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

The dev tools bind only a recorder that has no store, so they leave this one alone.
`bind` throws for a recorder created with a store, and once a recorder has written a row,
because the rows already in memory would be lost. `recorder.canBind` says whether a call
would succeed.

Each durable store keeps one table, `host_records`, keyed on [tenant](./glossary.md#tenant), conversation and the
record's id. The run id has its own column, because a reader asks for the rows of a set
of runs. The rest of the record is JSON. Each store creates its table with
`CREATE TABLE IF NOT EXISTS`, so a database written before the table existed gains it
the first time the store opens, and the shared store schema version did not move.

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
`console.error`. A listener that throws is caught too. A store failure never fails the tool because a missing
record costs a line in a report, and a failed tool costs the user their answer.

A failed record holds its outcome and nothing the thrown error said. An error message can
quote the request it failed on, and a row is no place for a credential.

## One clock

The recorder stamps times with `Date.now` unless it is given `now`. An event's `ts` comes
from the same kind of clock, so a record's time lines up with its tool call's. A host
that passes its own clock to a [turn](./glossary.md#turn) passes the same one to the recorder. The report clips
a record's time to its run, so a clock that drifts never adds time the run did not take.

## Erasing a conversation's records

`destroyMarkedConversation` removes a conversation's streams and [blobs](./glossary.md#blob). It does not reach
any store's tables, the recorder's included. The metrics and audit stores behave the same
way. Their rows hold no content, though, and a host record can, in its label, its facts
and a kept payload. So a host that destroys a conversation also calls:

<!-- docs-check setup
import type { HostRecorder } from '@rrharvey/whorl-metrics'
import type { ConversationScope } from '@rrharvey/whorl-log'
declare const recorder: HostRecorder
declare const scope: ConversationScope
-->

```ts
const removed = await recorder.erase(scope)
```

`erase` removes every record of that conversation and answers with how many it removed.
[`deleting-a-conversation.md`](./deleting-a-conversation.md) covers the destroy step.

## Open issues

- Reasoning tokens and vendor-run tool counts ([#45](https://github.com/rrharvey/whorl/issues/45))
- A run id for [slot](./glossary.md#slot) [resolvers](./glossary.md#resolver) ([#163](https://github.com/rrharvey/whorl/issues/163))
- The destroy step calling erasers ([#167](https://github.com/rrharvey/whorl/issues/167))
