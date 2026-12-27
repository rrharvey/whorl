# Writing a provider

<!-- covers: packages/whorl/src/run/model.ts packages/whorl/src/run/render.ts packages/testing/src/providers/** -->

A provider connects Whorl to one model API. Whorl ships three: `anthropicProvider()` for Anthropic's
Messages API, and `openaiProvider()` and `chatCompletionsProvider()` for OpenAI's Responses API and
the many hosts that copy its Chat Completions format.

Write your own when your model speaks none of these. Check
[`openai.md`](./openai.md#ollama-groq-and-other-hosts) first, because most local servers and hosted
APIs already work through Chat Completions.

You write two objects, one that builds the request and one that sends it. Then a test kit,
`@rharvey/whorl-testing/providers`, checks them against the rules on this page.

## What you will write

- **The [renderer](./glossary.md#renderer)** writes the request. Whorl hands it the messages and
  settings for one model call, and it returns the exact bytes to send. It is a pure function.
- **The [adapter](./glossary.md#adapter)** sends those bytes, passes the answer on piece by piece as
  it arrives, puts the token counts in Whorl's terms, and retries what can be retried.

The split exists so Whorl can rebuild any past request from the log alone, with no key and no
network. The dev tools and evals do that to show you the exact text a model was sent, and to check
it against the hash the log recorded.

Most of the rules below protect that rebuild or the honesty of the record: what was sent, what came
back, and what it cost. To run the kit, you record a few real exchanges with your API. It plays them
back through a stand-in `fetch` and fails on any rule your provider breaks. The last section shows
how.

## The two halves

`ModelProvider` is `{ renderer, adapter }`. A provider package exports a factory that
builds one, such as `anthropicProvider()`, and a host passes the result to `createAgent`
as its `provider`.

```ts partial
import type { ModelProvider } from '@rharvey/whorl/run'

export function notesProvider(options: NotesProviderOptions = {}): ModelProvider {
  return { renderer: notesRenderer, adapter: notesAdapter(options) }
}
```

The two share a `providerId`, such as `notes`. Whorl compares the id and never switches on
it: it sends reasoning back only to the provider whose id it carries, and price sheets look
prices up by it. A provider that could reach several hosts, as Chat Completions does, takes
the id as an option so each host gets its own.

## Writing the renderer

A renderer is `{ providerId, version, render(input) }`. `render` takes a `RenderInput`
and returns a `ProviderRequest` whose `body` holds the bytes the adapter will send.

### It is pure

`render` reads its input and nothing else: no clock, no randomness, no environment, no
network, no file. The log keeps the input, so a pure renderer can rebuild a request from
years ago by calling `render` again. A renderer that stamps the time or reads an
environment variable writes different bytes the second time, and the rebuild then fails
to match the hash the log recorded.

Everything that varies arrives in `RenderInput`: the model, the blocks, the model
settings, the tools, the tool choice and the reply schema.

### Blocks become messages

Each `Block` has a role (`system`, `user`, `assistant` or `tool`) and a list of parts.
Map them onto your API's messages. The built-in renderers show the usual moves:

- **The system prompt** may need lifting out of the message list into a parameter of its
  own, as Anthropic's `system` field does.
- **Neighbouring blocks** may need merging, when your API refuses two user messages in a
  row.
- **A tool result** goes wherever your API expects it, in a `tool` message or a user
  message.

Each part has a `kind`:

- **`text`**: plain text.
- **`tool-call`**: a call the model made. Its `arguments` are the JSON text exactly as the
  model wrote it. Send it on unchanged, or parse it if your API wants an object.
- **`tool-result`**: a tool's answer, with `isError` set when it failed.
- **`data`**: slot content, already wrapped in a tag that marks it as data. Send `text` as
  it stands, so what the model reads is what the record and the dev tools show.
- **`media`**: an image or a file, as base64. If your API cannot take its media type,
  throw `AssemblyError` with the code `unsupported-media`, so the step fails before any
  call goes out.

A block may carry `reasoning`, the opaque block your adapter returned on a previous step.
It is set only when that reasoning came from a provider with the same id, so send it
back in whatever form your API expects.

A block may carry `cacheBreakpoint`. If your API takes cache marks, put one there. If it
takes only one, keep the last. If it takes none, ignore the flag
([`customizing-the-prompt.md`](./customizing-the-prompt.md#keeping-requests-cheap) explains where the policy puts them).

### Absent means absent

When `tools` is empty, write no tools field. When `toolChoice` or `replySchema` is
absent, write nothing for it either. An empty array or an explicit `auto` is still bytes,
and a request that says nothing must keep the bytes it had before those settings existed.
Keep tools in the order given, because the order is part of the request.

### Settings a model cannot take

Some settings make no sense on some models, such as a temperature on a reasoning model.
Throw at render time only when your API has no way to express the setting at all. The
OpenAI renderer, for example, throws on `stopSequences` because the Responses API has no
stop field. Otherwise send the setting and let the API refuse it, so the developer sees
the provider's own words for what went wrong.

### Provider options

A host puts settings only your API has under `providerOptions`, keyed by your
`providerId`. Call `addProviderOptions` last in `render`, once the body holds everything
else. It merges your provider's options into the body and leaves other providers' out.

```ts
import type { RenderInput } from '@rharvey/whorl/run'
import { addProviderOptions } from '@rharvey/whorl/run/advanced'

function requestBody(input: RenderInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: input.model,
    limit: input.modelSettings.maxOutputTokens,
  }
  addProviderOptions(body, 'notes', input.modelSettings, {
    model: 'use model',
    limit: 'use maxOutputTokens',
  })
  return body
}
```

The last argument lists the fields an option may not set, each with what to use instead.
List every field your renderer writes from the input, and any that makes your API add or
drop content by itself, because the log must hold everything the model read. An option
that names one fails the step before the call.

If your API has nothing to offer here, throw an `AssemblyError` when options for your
provider arrive. The conformance kit fails a renderer that drops them in silence.

### The version

`version`, such as `notes/messages@1`, goes on each step's record as `rendererVersion`.
Change it whenever the bytes for the same input change: a new field, a renamed one, a
different default. A rebuild picks the renderer by this version, so two renderers that
write different bytes under one version make old steps rebuild wrong.

Keep the old renderer when you bump the version, and export it. A host lists renderers
besides its agent's own under `renderers`
([`configuring-an-agent.md`](./configuring-an-agent.md)), and the dev tools rebuild each
step with the renderer whose version that step recorded.

## Writing the adapter

An adapter is `{ providerId, send(request, options) }`. `send` posts `request.body`,
streams the answer, and resolves with a `ModelResponse`. Send the body as the renderer
wrote it. An adapter may add transport switches, such as `stream: true`, but must not
change what the renderer wrote, because the record shows the renderer's bytes as what the
model was sent.

Take a `fetch`, or a client built on one, as an option. The conformance kit needs it to
play back recorded answers, and hosts use it for proxies and tests.

### Streaming

Call `options.onDelta` for each piece of output as it arrives, in order:

- **`output`**: text of the answer.
- **`reasoning`**: text of the model's visible thinking.
- **`tool-arguments`**: a piece of a tool call's JSON, with that call's `toolCallId`.

Never await `onDelta`. A slow consumer would then slow the stream and skew the timing
Whorl records. Count every delta you report in `deltaCount`, and set `firstTokenAt` and
`lastTokenAt` from your clock when the first and last ones arrive.

The finished response must agree with the deltas. Joining the `output` deltas gives the
answer's text, and joining a call's `tool-arguments` deltas gives that call's
`arguments`, character for character.

### What the response holds

- **`parts`**: the answer's text, as inline content.
- **`toolCalls`**: each call's id, name and arguments as JSON text.
- **`reasoning`**: an opaque block to send back on the next step, labelled with your
  `providerId`. Store whatever your API needs to see again, such as a signed thinking
  block or an encrypted reasoning item.
- **`stopReason`**: why the model stopped, mapped onto Whorl's words: `end`, `max-tokens`,
  `stop-sequence`, `tool-use`, `refusal` or `other`. Map a reason you do not recognize to
  `other`, so a new one never makes an event unreadable.
- **`usage`**: the token counts, below.

## Usage

`usage.normalized` gives every provider's token counts one shape, so cost and metrics code
never branch per provider. Whorl only stores and adds these numbers. Your adapter does the
arithmetic, because only it knows what its provider's fields mean.

The three input counts never overlap. Their sum is everything the request sent, and each
one can carry its own price:

- **`inputTokens`**: input the provider neither read from its cache nor wrote to it.
- **`cacheReadTokens`**: input read from the cache.
- **`cacheWriteTokens`**: input written to the cache for a later request to read.

Many APIs count cached tokens inside their input figure. Take them out. `outputTokens` is
everything the model wrote, reasoning included, and `reasoningTokens` is the part of it
spent reasoning. Put your provider's own usage object, untouched, in `usage.provider`.
Whorl never reads it, and a host's metrics code may want a field the normalized shape
lacks.

| Count              | Anthropic                     | OpenAI Responses                          | Chat Completions                             |
| ------------------ | ----------------------------- | ----------------------------------------- | -------------------------------------------- |
| `inputTokens`      | `input_tokens`                | `input_tokens` less both cache counts     | `prompt_tokens` less both cache counts       |
| `cacheReadTokens`  | `cache_read_input_tokens`     | `input_tokens_details.cached_tokens`      | `prompt_tokens_details.cached_tokens`        |
| `cacheWriteTokens` | `cache_creation_input_tokens` | `input_tokens_details.cache_write_tokens` | `prompt_tokens_details.cache_write_tokens`   |
| `outputTokens`     | `output_tokens`               | `output_tokens`                           | `completion_tokens`                          |
| `reasoningTokens`  | not reported apart            | `output_tokens_details.reasoning_tokens`  | `completion_tokens_details.reasoning_tokens` |

## Errors and retries

### A broken stream keeps what arrived

When anything goes wrong, throw a `ModelStreamError` from `@rharvey/whorl/run/advanced`.
Its `partial` holds what had arrived: the text so far, any tool calls with whatever
arguments had streamed, the delta count, the timing and any usage already reported.
Output the user already read is a fact, so Whorl records it as an interrupted message
([`client-protocol.md`](./client-protocol.md#provisional-state)). A plain `Error`
loses it, and the run fails with nothing to show.

Give the error a short, stable `code` that code can match on, such as `rate_limit_error`
or `connection-error`, and set `retriable` to say whether another try could work. Use
`cancelled` when the caller's signal stopped the call.

### Retries are yours, and you report each one

Retry rate limits, overloads, server errors and dropped connections. Do not retry a bad
request or a cancelled call. Turn off any retries inside your HTTP client or SDK, because
a silent retry hides its wait inside the response time with nothing in the log to
explain it.

Before each wait, call `options.onRetry` with the attempt that failed, its code and
status, how long the provider asked you to wait, and how long you will wait. Honour
`retry-after` and `retry-after-ms` headers when the provider sends them, and back off on
your own schedule when it does not.

Never retry once output has streamed. The user may already have read it, and a second
answer behind it would not be the same request any more.

Stop when `options.signal` aborts: before the call, during the stream, or during a wait.

## Testing it

The conformance kit in `@rharvey/whorl-testing/providers` checks every rule on this page
that a test can check. It runs on vitest, and it plays recorded answers through a stand-in
`fetch`, so it needs no key and no network.

### Give it a factory

The kit calls your factory once per case with a `ProviderHarness`: a `fetch` that plays
the recording, a `sleep` that returns at once and records the wait, a `now` that ticks
forward, and a `random` that returns 0. Build your adapter with them.

<!-- docs-check setup
import type { ModelProvider } from '@rharvey/whorl/run'
declare function notesProvider(options: {
  readonly fetch?: typeof globalThis.fetch
  readonly apiKey?: string
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly now?: () => number
  readonly random?: () => number
}): ModelProvider
-->

```ts
import { readProviderFixtures, runProviderConformance } from '@rharvey/whorl-testing/providers'

runProviderConformance(
  'Notes',
  (harness) =>
    notesProvider({
      apiKey: 'test-key',
      fetch: harness.fetch,
      sleep: harness.sleep,
      now: harness.now,
      random: harness.random,
    }),
  { fixtures: readProviderFixtures(new URL('../fixtures/', import.meta.url)) },
)
```

Put this in a `*.test.ts` file. If your API's errors have a body of their own shape, pass
`errorBody` as well, a function from a status to the body text.

### Record the fixtures

A fixture is a JSON file that holds one request and the answer your API gave it: the
render input, the exact request body, the response's status, content type and body, and
what the adapter should make of it. `providerFixtureInputs(model)` gives three standard
requests: an answer in text, a forced tool call, and an answer that reads a tool's
result. Record each one against your real API in a live test:

```ts partial
import {
  providerFixtureInputs,
  recordProviderFixture,
  writeProviderFixture,
} from '@rharvey/whorl-testing/providers'

for (const { name, input } of providerFixtureInputs('notes-large')) {
  const fixture = await recordProviderFixture(
    (harness) => notesProvider({ apiKey: process.env['NOTES_API_KEY'], fetch: harness.fetch }),
    name,
    input,
  )
  writeProviderFixture(new URL('../fixtures/', import.meta.url), fixture)
}
```

The recorder keeps only the response's content type, so request ids stay out of the file.
What a fixture expects is what your adapter made of the answer when you recorded it, so
read each file before you commit it. The kit can only hold your adapter to what the
fixture says. Record again, and bump the renderer version, whenever the bytes change.

### What it checks

- **The renderer** writes the recorded bytes, names the right version, model and
  provider, and writes the same bytes under a different clock and randomness with the
  network and environment taken away.
- **Provider options** for your provider reach the request or are refused, and another
  provider's options change nothing.
- **The adapter** sends what the renderer wrote and turns the recording into the expected
  text, tool calls, stop reason, usage and reasoning. Its deltas join to the answer, and
  its timing and delta count agree with them.
- **A broken stream** is cut at a quarter, half and three quarters of each recording. The
  kit expects a `ModelStreamError` whose partial is a true start of the answer, and no
  second request once output has streamed.
- **Usage** holds whole numbers, with reasoning inside the output count.
- **Retries:** a 429 with `retry-after: 2` waits 2,000 ms and reports the retry first. A
  503 is retried after a wait of the adapter's choosing. A 400 is not retried.
- **Cancelling** stops the call before it starts, mid-stream, and during a wait.
- **`onDelta`** is never awaited.

The kit needs at least one fixture that streams text and one that calls a tool. It does
not check how a real model behaves, so keep a live test against your API as well.
[`testing.md`](./testing.md) covers the scripted model, for testing an agent with no
provider at all.

[Decision record 0069](./decisions/0069-providers-are-checked-against-recorded-exchanges.md)
says why the kit plays back HTTP and leaves every SDK out.
