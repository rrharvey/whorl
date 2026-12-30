# Finding out what went wrong

<!-- covers: packages/whorl/src/diagnostics/** -->

When something breaks in production, you want to hear about it, and you want enough detail to fix
it. Diagnostics sends a record of each run to a place you choose, such as a file or your logger. It
also reports trouble that no conversation would show, such as the database refusing a write.

Use diagnostics to be told, and [the dev tools](./devtools.md) to look closely once you know which
conversation to open. If you use a tracing service such as Grafana, Honeycomb or Datadog, start with
[OpenTelemetry](./opentelemetry.md), which does more of the work for you.

## Is it safe to turn on?

- **It never slows a user down.** Nothing waits for it, and an error in it is ignored.
- **It sends no messages or prompts.** Each piece of content is described by its type, size and
  hash. Error messages can quote content, so by default only the error's code is sent.
- **It never holds up a deletion,** because it keeps nothing.

The price of that is that it can miss things. If your server is down, nothing is sent for what
happened in the meantime. The [log](./event-log.md) still has all of it.

## Setting it up

<!-- docs-check setup
import type { ConversationScope, StorageDriver, StreamHub } from '@rharvey/whorl/log'
declare const driver: StorageDriver
declare const hub: StreamHub
declare const scope: ConversationScope
-->

```ts
import { createDiagnosticsReader, JsonlDiagnosticSink } from '@rharvey/whorl/diagnostics'

const sink = new JsonlDiagnosticSink({ path: 'data/diagnostics.jsonl' })
const diagnostics = createDiagnosticsReader({ driver, hub, sink })

await diagnostics.followConversation(scope) // when a conversation is used
```

Call `unfollowConversation` when a conversation goes quiet. It doesn't go in the `projections` list
of `createHttpHost`, because it doesn't save its place and would send old runs twice.

A **sink** is where the records go:

| Sink                   | What it does                                 |
| ---------------------- | -------------------------------------------- |
| `JsonlDiagnosticSink`  | Writes one record per line to a file         |
| `callbackSink`         | Calls your function, such as your own logger |
| `MemoryDiagnosticSink` | Keeps them in memory, for tests              |

## What you can add

- **Error messages.** Set `revealErrorMessages: true` if the place you send to is as private as your
  database.
- **Streamed text.** `deltaSink` reports the pieces of an answer, and your code's progress, as they
  arrive. It sends their size and never their content. This helps when streams break halfway.
- **Slow readers.** `watchReaderLag` tells you when metrics or audit falls behind. Watch this one,
  because a reader that stopped holds up every [deletion](./deleting-a-conversation.md).
- **What the user saw.** `measurementReporter` takes times measured in the browser, such as how long
  the first word took.
- **Stuck runs.** `findStalledRuns` is a function you call. It lists runs that asked the model
  something and never heard back.

## Sending less

Everything is sent by default. To send a share of the runs, pass `sample: sampleRate(0.1)`, from
`@rharvey/whorl/diagnostics/advanced`, for one in ten. It keeps or drops a run as a whole, so you
never get half of one. Trouble that belongs to no run is always sent.

If a request to your server carries a `traceparent` header, the run uses that trace id, so you can
match it to your other logs.

Records you have sent are out of Whorl's reach. Deleting a conversation doesn't delete them, so keep
them only as long as you need.

The reasons are in records [0018](./decisions/0018-diagnostics-keeps-nothing.md),
[0019](./decisions/0019-sample-by-trace-and-keep-every-fault.md),
[0020](./decisions/0020-diagnostics-sends-shape-never-content.md) and
[0076](./decisions/0076-diagnostics-keeps-back-error-messages.md).
