# Running an agent on Ollama, Groq and other OpenAI-style hosts

<!-- covers: packages/openai/src/chat-render.ts packages/openai/src/chat-adapter.ts packages/openai/src/provider.ts -->

`chatCompletionsProvider()` runs a Whorl agent on any host that speaks OpenAI's Chat
Completions format. That covers local model servers such as Ollama, LM Studio and vLLM,
and hosted ones such as Groq, OpenRouter and DeepSeek. It ships in
`@rharvey/whorl-openai`, beside `openaiProvider()`, and you point it at a host with a
`baseURL`.

Use it for every host except OpenAI itself. OpenAI's own models belong on
`openaiProvider()`, which speaks the newer Responses API: on Chat Completions the GPT-6
models cannot call tools, and no model there keeps its reasoning between
[steps](./glossary.md#step). [`openai.md`](./openai.md) covers that provider.

Like every provider, this one has two halves. `chatCompletionsRenderer`, the
[renderer](./glossary.md#renderer), turns the [blocks](./glossary.md#block) an
[assembly policy](./glossary.md#assembly-policy) chose into the exact bytes of a request.
`chatCompletionsAdapter`, the [adapter](./glossary.md#adapter), sends them, streams the
answer and retries what can be retried.

Four things to know before you start:

- **You name the host.** `providerId`, such as `'ollama'`, goes on every record, and price
  sheets look prices up by it.
- **The request holds only the fields every host shares.** A setting a host does not
  take comes back as an error that names it.
- **Reasoning goes back to the host that wrote it.** Hosts that show their reasoning get
  it back on the next request, under the field name they used.
- **There are no cache marks.** The format has no field for them, so hosts cache on their
  own or not at all.

## Which provider to use

| You run                                    | Use                                                           |
| ------------------------------------------ | ------------------------------------------------------------- |
| OpenAI's models, on OpenAI or Azure OpenAI | `openaiProvider()`                                            |
| Models on any other OpenAI-style host      | `chatCompletionsProvider()`                                   |
| Claude models                              | `anthropicProvider()`                                         |
| A model API that speaks none of these      | your own ([`writing-a-provider.md`](./writing-a-provider.md)) |

`openaiProvider()` gets cache marks, encrypted reasoning carried between steps, and tool
calls on every OpenAI model. `chatCompletionsProvider()` gives those up to reach every
other host with one setting.

## Using it

Install the package, then hand `chatCompletionsProvider()` to `createAgent` as its
`provider`, with the host's address and a name for it.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-openai
```

```ts partial
import { createAgent } from '@rharvey/whorl'
import { chatCompletionsProvider } from '@rharvey/whorl-openai'

export default createAgent({
  provider: chatCompletionsProvider({
    providerId: 'ollama',
    baseURL: 'http://localhost:11434/v1',
  }),
  model: 'qwen3.5:9b',
  systemPrompt: 'You are a concise assistant.',
})
```

There is no default model, because each host serves its own. Name one the host lists.

| Host       | `baseURL`                        | Key                              |
| ---------- | -------------------------------- | -------------------------------- |
| Ollama     | `http://localhost:11434/v1`      | None                             |
| LM Studio  | `http://localhost:1234/v1`       | None                             |
| vLLM       | `http://localhost:8000/v1`       | Only if started with `--api-key` |
| Groq       | `https://api.groq.com/openai/v1` | Required                         |
| OpenRouter | `https://openrouter.ai/api/v1`   | Required                         |
| DeepSeek   | `https://api.deepseek.com`       | Required                         |

- **Pass the key as `apiKey`.** The adapter never reads `OPENAI_API_KEY` or any other
  environment variable, so an OpenAI key is never sent to another host. With no key, the
  request carries no `Authorization` header.
- **`client` takes your own SDK client**, for a proxy or a test double. It needs only
  `chat.completions.create` in its streaming form.

## How the request is built

The renderer writes one message per turn of the conversation, in the order the policy
chose. No setting changes the bytes, so the dev tools can rebuild any old request from
the record alone.

| Whorl                    | Chat Completions                             |
| ------------------------ | -------------------------------------------- |
| System blocks            | One `system` message, first                  |
| A user or slot block     | A `user` message                             |
| An assistant block       | An `assistant` message with its `tool_calls` |
| A tool result            | A `tool` message                             |
| `maxOutputTokens`        | `max_tokens`                                 |
| `stopSequences`          | `stop`                                       |
| `effort`                 | `reasoning_effort`                           |
| `thinking: 'off'`        | `reasoning_effort: none`                     |
| `ToolChoice` `any`       | `tool_choice: required`                      |
| `disableParallelToolUse` | `parallel_tool_calls: false`                 |
| `replySchema`            | `response_format`, a strict `json_schema`    |

- **A field only your host has goes in `providerOptions`,** under the `providerId` you gave
  `chatCompletionsProvider()`. OpenRouter's `provider` routing and a `seed` both work this
  way ([Settings only one provider has](./step-settings.md#settings-only-one-provider-has)).
  Whorl refuses the fields it writes, and the ones it knows add or drop content. It cannot
  know every host's, so check what an option does before you use it.
- **The system prompt is a `system` message, not `developer`.** Many hosts know only
  `system`.
- **The limit is `max_tokens`.** Every host takes that name. OpenAI's reasoning models
  refuse it, which is one more reason they belong on `openaiProvider()`.
- **`strict` is written only on a strict tool.** Leaving it out means not strict on every
  host, and some hosts refuse a field they do not know.
- **A call's arguments go back as the model wrote them.** The format takes them as a
  string, so nothing parses or reorders them.
- **A failed tool result is sent as its text.** The format has no error flag, and the
  text already says what failed.

## Replies that match a schema

A step with a `replySchema` asks the host to hold the reply to it, as
[`checking-a-reply.md`](./checking-a-reply.md) describes. `replyFormat` on
`chatCompletionsProvider()` says how.

- **`json-schema`, the default,** writes `response_format` with a strict `json_schema`.
  Support varies by host and model, and a host that refuses it answers with a 400.
- **`json-object`** writes `response_format: { type: json_object }`, for hosts such as
  DeepSeek that offer nothing else. It promises JSON of no particular shape, so your
  system prompt has to describe the shape. Whorl writes none into it.
- **Each mode has its own renderer version.** The `json-object` renderer writes
  `openai/chat-completions+json-object@1`, so the dev tools rebuild each step with the
  renderer that wrote it.
- **A refusal ends the reply.** A host that sends a `refusal` gets its words stored as the
  reply's text and the stop reason `refusal`.

## What the adapter adds

The adapter adds two fields to every request: `stream: true`, and
`stream_options: { include_usage: true }`, without which no host reports token counts on
a stream.

## Reasoning across steps

Reasoning models on these hosts send their reasoning as plain text beside the answer.
Hosts disagree on the field's name. vLLM, Groq and OpenRouter call it `reasoning`, and
DeepSeek and LM Studio call it `reasoning_content`.

- **The adapter streams the reasoning** to the client as reasoning deltas, and stores the
  text with the field's name as the node's reasoning block.
- **The renderer sends it back** on the assistant message, under the same name. DeepSeek
  refuses a request with tools when the reasoning is missing, and OpenRouter needs it to
  keep a model's reasoning across tool calls.
- **Reasoning goes only to the host that wrote it.** The default policy sends a node's
  reasoning only when its `providerId` matches, so a conversation moved to another host
  loses its earlier reasoning and keeps working.

## Usage and cost

Hosts count cached tokens inside `prompt_tokens`. Whorl's `inputTokens` is input the
cache did not cover, so the adapter subtracts:

| Whorl count        | Taken from the host's usage                                                    |
| ------------------ | ------------------------------------------------------------------------------ |
| `inputTokens`      | `prompt_tokens` minus the cache reads and writes                               |
| `cacheReadTokens`  | `prompt_tokens_details.cached_tokens`, or DeepSeek's `prompt_cache_hit_tokens` |
| `cacheWriteTokens` | `prompt_tokens_details.cache_write_tokens`, from OpenRouter                    |
| `outputTokens`     | `completion_tokens`                                                            |
| `reasoningTokens`  | `completion_tokens_details.reasoning_tokens`                                   |

- **A price sheet keys on `providerId/model`.** Two hosts can serve one model at
  different prices, so each gets its own row. [`metrics.md`](./metrics.md) covers price
  sheets. A local host needs no row.
- **The host's own usage object is kept** in `usage.provider`, so a field the counts leave
  out is still on the record.
- **A response with no usage fails** with the code `no-usage`. The request asks for usage,
  so a host that sends none is not reporting what it spent.

## Errors and retries

The adapter retries a rate limit, an overload, a server error or a dropped connection, up
to `maxRetries` times, and reports each retry before it waits. It never retries once the
stream has started, because the user may already have seen part of the answer.

A 400 is never retried. A host or model that refuses a setting answers with a message
that names it, and that error lands on `model.response.failed`, where the dev tools show
it. Hosts differ most on these:

- **`reasoning_effort`.** Ollama and Groq read it. Other hosts may ignore it or refuse
  it, and the values a model takes vary.
- **`tool_choice`.** Ollama ignores it, so a forced tool call there is only a request.
- **The reasoning field on a sent message.** A host that refuses it answers with a 400 on
  the step after a reasoning model replied.

[Record 0061](./decisions/0061-openai-compatible-hosts-run-on-chat-completions.md)
explains why this provider lives in the OpenAI package, and why it writes only the
shared fields.
