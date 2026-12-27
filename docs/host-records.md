# Recording a tool's outside calls

<!-- covers: packages/whorl/src/metrics/host-record.ts packages/whorl/src/metrics/host-recorder.ts packages/whorl/src/metrics/host-cost.ts packages/whorl/src/sqlite-stores/host-records.ts packages/postgres/src/stores/host-records.ts -->

A tool often calls services of its own, such as a paid forecast search or a small model that writes
a summary. Whorl can't see inside your tool, so it doesn't know those calls happened or what they
cost. If your code records them, the dev tools show each one as an **outside call** under the tool
that made it, and add its cost to the total.

Whorl comes with a recorder for this. You wrap each outside call in `recorder.record`, and it notes
how long the call took, whether it worked and what it cost.

Two jobs stay with you, and this page covers both. When you erase a conversation, erase its rows
too. And if you want a spending limit, your code has to enforce it.

## What Whorl records, and what you must

Whorl records what goes through it: messages, its own model calls, each tool call's arguments and
result, who approved what, and every change to a slot. Anything else is for your code to record:

- calls a tool makes to other services
- why a tool chose the answer it gave
- model calls you make outside a conversation, such as in a nightly job
- model calls a [reply check](./checking-a-reply.md) makes
- old versions of any text a slot only refers to

The recorder covers the first kind. It keeps the rows in a table beside the log. If you already have
a table like that, keep it, and tell the dev tools how to read it.

## Recording a call

<!-- docs-check setup
declare const forecasts: { search(place: string): Promise<string[]> }
-->

```ts
import { createHostRecorder, tool } from '@rharvey/whorl'

export const recorder = createHostRecorder()

export const weather = tool({
  name: 'weather',
  description: 'Looks up the forecast for a place.',
  inputSchema: { type: 'object', properties: { place: { type: 'string' } } },
  run: (args, context) =>
    recorder.record(context, { kind: 'search', label: 'forecast search' }, async (item) => {
      const hits = await forecasts.search(String(args.place))
      item.spend('forecast-query', 1)
      item.facts({ results: hits.length })
      return hits.join('\n')
    }),
})
```

`record` returns whatever your function returns, and passes on anything it throws. `kind` is a word
you choose, and `label` is the line the dev tools show.

Say what the call cost in whichever way the service charges:

| The service charges              | Call                                                                    |
| -------------------------------- | ----------------------------------------------------------------------- |
| By the token, such as a model    | `item.modelUsage({ providerId, model }, { inputTokens, outputTokens })` |
| By the request, such as a search | `item.spend('forecast-query', 1)`                                       |
| An amount it tells you           | `item.costUsd(0.004)`                                                   |

The first two are priced from your [price list](./metrics.md#prices), so correcting a price corrects
old records too. When a record has both, the price list wins. If the list is missing a price, the
stated amount is used, and without one the total says "at least".

`item.facts` adds small details to show beside the row. `item.payload` keeps the request and
response, and is ignored unless you create the recorder with `keepPayloads: true`, because they can
hold private text.

Don't record a run that Whorl itself starts from your tool. Whorl already counts it.

`examples/recorded-tool` is a small project that does this with no API key.

## Where the rows are kept

With `whorl-dev`, put the recorder in the config as `hostRecorder`. The rows go in the same SQLite
file as the log:

```js
export default agentServeConfig(weatherAgent, { provider, hostRecorder: recorder })
```

On your own server, give the recorder a store when you create it:

<!-- docs-check setup
import type { PostgresDriver } from '@rharvey/whorl-postgres'
declare const driver: PostgresDriver
-->

```ts
import { createHostRecorder } from '@rharvey/whorl/metrics'
import { PostgresHostRecordStore } from '@rharvey/whorl-postgres/stores'

const recorder = createHostRecorder({ store: await PostgresHostRecordStore.open(driver) })
```

`SqliteHostRecordStore` in `@rharvey/whorl/sqlite-stores` does the same for SQLite. With no store,
the rows stay in memory and are gone when the process ends.

A row is saved before the call starts and again when it ends, so a crash still leaves a sign that
money may have been spent. If saving fails, your tool carries on and the error goes to `onError`. A
missing row costs a line in a report. A failed tool would cost the user their answer.

## Using a table of your own

Every tool is given ids in its `context`. Save them with each row, and you can match it to the log
later:

| Field                                    | What it matches                                             |
| ---------------------------------------- | ----------------------------------------------------------- |
| `runId`                                  | The run, and every step and model call in it                |
| `toolCallId`                             | This call, and the result the model read                    |
| `scope.tenantId`, `scope.conversationId` | The conversation, which is also what gets deleted           |
| `principal`                              | The person it was for, as the id you gave Whorl             |
| `idempotencyKey`                         | This call, and the same call if it runs again after a crash |

To show the rows in the dev tools, pass a `hostRecords` function in the config in place of
`hostRecorder`. It gets a conversation and a list of run ids, and returns the matching
[records](./reference/api/@rharvey/whorl/metrics.md#hostrecord). A call made outside any
conversation has no run id, so it belongs in your own table and won't show up there.

## Erasing the rows

A row can hold a user's words, so it has to go when its conversation is
[erased](./deleting-a-conversation.md#your-own-tables). Pass `recorder.erase` in the `erasers` of
`destroyMarkedConversation`, and a function like it for each table of your own. `whorl-dev` does
this for its recorder.

## Setting a spending limit

Whorl never stops a turn because of what it cost. Who pays, how much and over how long are your
decisions. To set a limit, check before each turn, in your own code in front of the message route.
Add what [Whorl's metrics](./metrics.md) say to what your own rows say, and refuse the message if it
is too much. `priceUsage` and `priceSpend` price your rows from the same list.

Within one turn, `maxSteps` limits how many times the model is called, and `turnTimeoutMs` how long
it may work.

## Open issues

- A run id for slot resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
