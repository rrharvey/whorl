# Recording a tool's outside calls

<!-- covers: packages/whorl/src/metrics/host-record.ts packages/whorl/src/metrics/host-recorder.ts packages/whorl/src/metrics/host-cost.ts packages/whorl/src/sqlite-stores/host-records.ts packages/postgres/src/stores/host-records.ts packages/anthropic/src/read.ts packages/openai/src/read.ts -->

A tool often calls services of its own, such as a paid forecast search or a small model that writes
a summary. Whorl can't see inside your tool, so it doesn't know those calls happened or what they
cost. If your code records them, the dev tools show each one as an **outside call** under the tool
that made it, and add its cost to the total.

Whorl comes with a recorder for this. You wrap each outside call in `recorder.record`, and it notes
how long the call took, whether it worked and what it cost. It can also keep what went in and what
came out. For a model call, the dev tools then show the request and the response the way they show
a model call Whorl made.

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

`item.facts` adds small details to show beside the row.

Don't record a run that Whorl itself starts from your tool. Whorl already counts it.

`examples/recorded-tool` is a small project that does this with no API key.

## Keeping what went in and what came out

A record can also hold what the call was given and what it answered. The dev tools show each in a
section of its own when you open the record:

| Call                  | What it keeps                                        |
| --------------------- | ---------------------------------------------------- |
| `item.input(value)`   | What the call was given, such as a search's query    |
| `item.output(value)`  | What it answered, such as the search's results       |
| `item.payload(value)` | Anything else, such as a service's own response body |

The recorder ignores all three unless you create it with `keepPayloads: true`. They can hold a
user's words or a secret, so keeping them is your choice to make.

## Recording a model call

A tool that calls a model can record what it asked and what came back. The dev tools then show a
Request and a Response section under the record, laid out like a model call Whorl made, whichever
provider answered.

<!-- docs-check setup
import { createHostRecorder, tool } from '@rharvey/whorl'
declare const client: { messages: { create(body: object): Promise<{ usage: { input_tokens: number; output_tokens: number } }> } }
const recorder = createHostRecorder({ keepPayloads: true })
-->

```ts
import { readMessagesRequest, readMessagesResponse } from '@rharvey/whorl-anthropic'

export const summarize = tool({
  name: 'summarize',
  description: 'Writes a one-line summary of a note.',
  inputSchema: { type: 'object', properties: { note: { type: 'string' } } },
  run: (args, context) =>
    recorder.record(context, { kind: 'model', label: 'note summary' }, async (item) => {
      const body = {
        model: 'claude-haiku-4-5',
        max_tokens: 200,
        messages: [{ role: 'user', content: `Summarize: ${String(args.note)}` }],
      }
      const request = readMessagesRequest(body)
      if (request !== undefined) item.modelRequest(request)

      const answer = await client.messages.create(body)
      item.modelUsage(
        { providerId: 'anthropic', model: body.model },
        { inputTokens: answer.usage.input_tokens, outputTokens: answer.usage.output_tokens },
      )
      const response = readMessagesResponse(answer)
      if (response !== undefined) item.modelResponse(response)
      return (
        response?.parts?.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('') ?? ''
      )
    }),
})
```

Each provider package reads its own bodies into the one shape a record holds, so the dev tools need
to know nothing about the provider:

| The body is from         | Functions                                                   | Package                    |
| ------------------------ | ----------------------------------------------------------- | -------------------------- |
| Anthropic's Messages API | `readMessagesRequest`, `readMessagesResponse`               | `@rharvey/whorl-anthropic` |
| OpenAI's Responses API   | `readResponsesRequest`, `readResponsesResponse`             | `@rharvey/whorl-openai`    |
| A Chat Completions API   | `readChatCompletionsRequest`, `readChatCompletionsResponse` | `@rharvey/whorl-openai`    |

A reader takes the body as an object or as JSON text. It returns `undefined` for a body it can't
read, and never throws. It copies text, tool calls and tool results. Anything else, such as an
image, becomes a part that only names its type. A response reader wants the whole response. If you
streamed the call, pass the final message your client library put together.

For another provider, or a body you build yourself, fill the
[same shape](./reference/api/@rharvey/whorl/metrics.md#hostmodelcall) by hand.

Two more calls record trouble. Call `item.modelAttempt` each time an attempt fails and you send it
again, and `item.modelFailure` when the call fails for good.

What the recorder keeps depends on `keepPayloads`, because a request and an error message can both
quote a user:

| What you gave it                         | Kept by default | Kept with `keepPayloads` |
| ---------------------------------------- | --------------- | ------------------------ |
| The request                              | No              | Yes                      |
| The response's parts                     | No              | Yes                      |
| The response's stop reason               | Yes             | Yes                      |
| An attempt's time, status, code and wait | Yes             | Yes                      |
| A failure's status and code              | Yes             | Yes                      |
| The message of an attempt or a failure   | No              | Yes                      |

So a recorder that keeps no text still shows that a call was cut off or sent twice.

The dev tools never claim this request is what the model received. Whorl did not send it, so the
Request section says your code wrote it down. Keep the provider's own body with `item.payload` when
you need the exact bytes.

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

If your table already holds a provider's request and response bodies, change nothing you store.
Run them through the readers above when the function answers, and set the record's `modelCall`:

<!-- docs-check setup
import type { HostRecord } from '@rharvey/whorl/metrics'
import { readResponsesRequest, readResponsesResponse } from '@rharvey/whorl-openai'
declare const row: { record: HostRecord; requestBody: string; responseBody: string }
-->

```ts
const request = readResponsesRequest(row.requestBody)
const response = readResponsesResponse(row.responseBody)
const record: HostRecord = {
  ...row.record,
  modelCall: {
    ...(request === undefined ? {} : { request }),
    ...(response === undefined ? {} : { response }),
  },
}
```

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

The reasons for the shape of a recorded model call are in record
[0084](./decisions/0084-a-host-record-holds-a-model-call-in-one-shape.md).

## Open issues

- A run id for slot resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
