# Running an agent on OpenAI

<!-- covers: packages/openai/src/** -->

`@rharvey/whorl-openai` runs a Whorl agent on OpenAI's models. It has the same two
halves as every provider package. `openaiRenderer`, the [renderer](./glossary.md#renderer), turns the
[blocks](./glossary.md#block) an [assembly policy](./glossary.md#assembly-policy) chose into
the exact bytes of a request. `openaiAdapter`, the [adapter](./glossary.md#adapter), sends them, streams the answer and
retries what can be retried. For any other host that copies OpenAI's API, such as Ollama
or Groq, use `chatCompletionsProvider()` from the same package, which
[`openai-compatible-hosts.md`](./openai-compatible-hosts.md) covers.

The package talks to the Responses API, the one OpenAI recommends for new work. It is the
only OpenAI API that calls tools on the GPT-6 models, and the only one that carries the
model's reasoning from one [step](./glossary.md#step) to the next. Every request goes out
with `store: false`, because Whorl's log already holds the history, so each request
carries everything the model needs and OpenAI keeps no copy.

Four things behave differently from the Anthropic package:

- **Reasoning stays hidden.** OpenAI returns its reasoning encrypted. The adapter stores
  it and the renderer sends it back, but the dev tools show only `reasoningTokens`.
- **Usage is translated.** OpenAI counts cached tokens inside its input figure, and the
  adapter takes them out so the counts mean what they mean for every provider.
- **Cache marks go only to models that take them.** GPT-5.6 and later do, and earlier
  models refuse them.
- **Stop sequences are refused.** The Responses API has no such field, so a step that
  sets one fails before it is sent.

## Which provider to use

The package holds two providers. Pick by who serves the model.

| You run                                    | Use                         |
| ------------------------------------------ | --------------------------- |
| OpenAI's models, on OpenAI or Azure OpenAI | `openaiProvider()`          |
| Models on any other OpenAI-style host      | `chatCompletionsProvider()` |

- **`openaiProvider()` speaks the Responses API.** It gets cache marks, reasoning carried
  between steps, and tool calls on every OpenAI model. Other hosts rarely offer this API.
- **`chatCompletionsProvider()` speaks Chat Completions,** the older format nearly every
  other host copies. On OpenAI's own GPT-6 models it cannot call tools, so do not point it
  at OpenAI.

For an API that speaks neither format, write a provider of your own
([`writing-a-provider.md`](./writing-a-provider.md)).

## Using it

Install the package, then hand `openaiProvider()` to `createAgent` as its `provider`. The
adapter inside reads `OPENAI_API_KEY` when you pass no key.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-openai
```

```ts partial
import { createAgent } from '@rharvey/whorl'
import { DEFAULT_MODEL, openaiProvider } from '@rharvey/whorl-openai'

export default createAgent({
  provider: openaiProvider(),
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
})
```

`DEFAULT_MODEL` is `gpt-6.2-sol`. Name any other model the Responses API serves.
`openaiProvider({ client })` takes your own client, for a proxy, Azure OpenAI or a test
double. It needs only `responses.create` in its streaming form.

## How the request is built

The renderer writes one item per message, call and result, in the order the policy chose.

| Whorl                    | Responses API                               |
| ------------------------ | ------------------------------------------- |
| System blocks            | One `developer` message, first in `input`   |
| A user or slot block     | A `message` item with `input_text` blocks   |
| An assistant block       | `message` items, then `function_call` items |
| A tool result            | A `function_call_output` item               |
| `effort`                 | `reasoning.effort`, the same words          |
| `thinking: 'off'`        | `reasoning.effort: none`                    |
| `ToolChoice` `any`       | `tool_choice: required`                     |
| `disableParallelToolUse` | `parallel_tool_calls: false`                |
| `maxOutputTokens`        | `max_output_tokens`                         |
| `replySchema`            | `text.format`, a strict `json_schema`       |

- **`providerOptions.openai` merges into the body.** Use it for `text.verbosity`,
  `reasoning.summary` and other fields only OpenAI has. `store` and `previous_response_id`
  are refused, because the log holds the history
  ([Settings only one provider has](./step-settings.md#settings-only-one-provider-has)).
- **The system prompt is a message, not `instructions`.** OpenAI refuses a cache mark on
  `instructions`, and the policy may mark the end of the system region.
- **A call's arguments go back as the model wrote them.** The API takes them as a string,
  so nothing parses or reorders them.
- **A failed tool result is sent as its text.** The API has no error flag, and the text
  already says what failed.
- **Every tool says whether it is strict.** A tool that says nothing gets its schema made
  strict by OpenAI when it can be, which would change what it accepts.
- **A forced tool call keeps reasoning on.** OpenAI allows both at once, so this renderer
  has no rule like the Anthropic one that turns thinking off.

## Reasoning across steps

A response can reason, say a sentence, reason again and then call a tool. OpenAI wants
those items back in that order, and refuses a reasoning item sent without the item that
followed it.

- **The adapter stores the response's item list** as the node's reasoning block, which
  Whorl stores as it is and never reads. Reasoning items are kept whole. Messages and
  calls keep their ids and `phase` but lose their text and arguments, which the node
  already holds.
- **The renderer walks that list** and fills in each message's text and each call's
  arguments from the node. So the record holds one copy of the text, and the dev tools
  show the request the model really read.
- **A dropped call takes its reasoning with it.** When the policy drops a call that never
  got an answer, the renderer leaves out the reasoning item right before it. The model
  loses that reasoning, and the request still goes through.

The list is stored only when it holds a reasoning item or a message `phase`. Otherwise
the renderer has nothing to restore, and the plain order is the same.

## Usage and cost

OpenAI's `input_tokens` counts every input token, the cached ones included. Whorl's
`inputTokens` is input the cache did not cover, so the adapter subtracts:

| Whorl count        | Taken from OpenAI's usage                                       |
| ------------------ | --------------------------------------------------------------- |
| `inputTokens`      | `input_tokens` minus `cached_tokens` minus `cache_write_tokens` |
| `cacheReadTokens`  | `input_tokens_details.cached_tokens`                            |
| `cacheWriteTokens` | `input_tokens_details.cache_write_tokens`, GPT-5.6 and later    |
| `outputTokens`     | `output_tokens`                                                 |
| `reasoningTokens`  | `output_tokens_details.reasoning_tokens`                        |

- **A price sheet lists OpenAI's published rates as they are.** The counts never overlap,
  so each takes its own rate. [`metrics.md`](./metrics.md) covers price sheets.
- **Reasoning tokens have no rate.** They are part of `outputTokens`, and OpenAI bills
  them as output.
- **OpenAI's own usage object is kept** in `usage.provider`, so a field the counts leave
  out is still on the record.
- **A stream that breaks records no usage.** OpenAI reports usage only on its last event.

## Caching

OpenAI caches the longest stretch at the front of a request that matches a request it saw before.
[`provider-caching.md`](./provider-caching.md) covers where the policy marks it.

- **GPT-5.6 and later take explicit marks.** The renderer writes
  `prompt_cache_options: { mode: explicit }` and a `prompt_cache_breakpoint` on the last
  content block of each marked block. A write costs 1.25 times the input price, and a read
  a tenth of it or less.
- **Earlier models get no marks.** GPT-5.5 and before refuse both fields with a 400, and
  cache on their own with no write charge. `takesCacheMarks` names the models from the id
  alone. An Azure deployment name that hides an older model gets marks and the 400.
- **A tool result always goes out as a list holding one text block.** Its shape never
  changes when a mark lands on it, so a mark moving between steps never breaks the match.
- **A mark on an assistant message does nothing.** OpenAI accepts it there and writes
  nothing. The policy marks the last message of the transcript, which is almost always a
  user message or a tool result.

## Errors and retries

The adapter retries a rate limit, an overload, a server error or a dropped connection, up
to `maxRetries` times, and reports each retry before it waits. It never retries once the
stream has started, because the user may already have seen part of the answer.

A 400 is never retried. A model that refuses a setting answers with a message that names
it and lists what it takes. GPT-6.2, for one, refuses `reasoning.effort: none`, so
`thinking: 'off'` fails on it. That error lands on `model.response.failed`, and the dev
tools show it.

[Record 0053](./decisions/0053-openai-runs-on-the-responses-api.md) explains why the
package targets the Responses API.
