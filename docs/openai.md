# Using OpenAI and other model hosts

<!-- covers: packages/openai/src/** -->

A Whorl agent can run on any model. This page covers two groups: OpenAI's own models, and the many
services that copy OpenAI's API, such as Ollama, LM Studio, vLLM, Groq, OpenRouter and DeepSeek.
Some of those run on your own machine, so you can try an agent without paying for a hosted model.

One package, `@rharvey/whorl-openai`, handles both. You pass a provider to your agent, and its
tools, prompt and everything else stay the same. A provider is the piece that turns Whorl's request
into the form one service expects, sends it, and reads the answer.

## Which provider to use

| You run                                    | Use                                             |
| ------------------------------------------ | ----------------------------------------------- |
| OpenAI's models, on OpenAI or Azure OpenAI | `openaiProvider()`                              |
| Models on any other OpenAI-style host      | `chatCompletionsProvider()`                     |
| A service that speaks neither format       | [a provider you write](./writing-a-provider.md) |

The two exist because OpenAI has two APIs. `openaiProvider()` speaks the newer one, the Responses
API. It is the only one where the GPT-6 models can call tools and keep their reasoning from one
model call to the next. Other hosts rarely offer it. They copy the older one, Chat Completions, so
`chatCompletionsProvider()` speaks that. Don't point it at OpenAI itself.

Neither asks the service to remember anything. Whorl sends the whole conversation each time, because
its own log already holds the history.

## OpenAI

Install the package and set `OPENAI_API_KEY`:

```sh
pnpm add @rharvey/whorl @rharvey/whorl-openai
```

```ts
import { createAgent } from '@rharvey/whorl'
import { DEFAULT_MODEL, openaiProvider } from '@rharvey/whorl-openai'

export default createAgent({
  provider: openaiProvider(), // reads OPENAI_API_KEY
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
})
```

`DEFAULT_MODEL` is `gpt-6.2-sol`. You can name any other model the Responses API serves. Pass
`openaiProvider({ client })` to use your own client, for a proxy or Azure OpenAI.

- **Reasoning stays hidden.** OpenAI returns the model's reasoning encrypted. Whorl keeps it and
  sends it back on the next call, but the dev tools can only show how many tokens it used.
- **Stop sequences are refused.** The Responses API has no such setting, so a call that sets one
  fails before it is sent.
- **Some models refuse some settings.** GPT-6.2 always reasons, for example, so
  `thinking: 'off'` fails on it. The error names the setting, and the dev tools show it.
- **Caching works on its own.** GPT-5.6 and later take cache marks, which Whorl adds. Older
  models cache without them. An Azure deployment name that hides an older model gets the marks
  and fails with a 400, so give the deployment a name that starts with the model's.

## Ollama, Groq and other hosts

Give `chatCompletionsProvider()` the host's address and a name for it:

```ts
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

| Host       | `baseURL`                        | Key                              |
| ---------- | -------------------------------- | -------------------------------- |
| Ollama     | `http://localhost:11434/v1`      | None                             |
| LM Studio  | `http://localhost:1234/v1`       | None                             |
| vLLM       | `http://localhost:8000/v1`       | Only if started with `--api-key` |
| Groq       | `https://api.groq.com/openai/v1` | Required                         |
| OpenRouter | `https://openrouter.ai/api/v1`   | Required                         |
| DeepSeek   | `https://api.deepseek.com`       | Required                         |

- **Pass the key as `apiKey`.** The provider reads no environment variable, so an OpenAI key is
  never sent to another host by accident.
- **There is no default model,** because each host serves its own.
- **`providerId` goes on every record.** Prices are looked up by it, so two hosts that serve the
  same model can have different prices.

Hosts differ, and Whorl sends only the fields they all share. Expect these:

- **JSON replies.** With a [reply schema](./structured-replies.md), Whorl asks the host to hold
  the reply to it. A host that can't, such as DeepSeek, needs `replyFormat: 'json-object'`. That
  promises JSON of any shape, so describe the shape in your system prompt.
- **Forced tool calls.** Ollama ignores the request to call a tool, so the model may not.
- **Effort.** Ollama and Groq read `effort`. Other hosts may ignore it or refuse it.
- **Caching.** The format has no cache marks. A host caches on its own or not at all.
- **Reasoning.** Whorl sends a model's reasoning back to the host that wrote it. A
  conversation moved to another host carries on without it.

## Settings only one provider has

Put them in `providerOptions`, under the provider's id: `openai`, or the `providerId` you chose.
OpenAI's `text.verbosity` and OpenRouter's `provider` routing both go there. Whorl refuses a
field it writes itself, because the two would clash.
[Settings per step](./step-settings.md#settings-only-one-provider-has) has an example.

## Tokens and cost

These services count cached tokens inside the input count. Whorl takes them out, so
`inputTokens` means the same for every provider, and you can copy a service's published rates
into your price list as they are. Reasoning tokens are part of `outputTokens` and are billed as
output. [Metrics and cost](./metrics.md) covers price lists.

## Errors

Both providers try again after a rate limit, an overload, a server error or a dropped
connection, up to `maxRetries` times. They never try again once text has started to arrive,
because the user may have read some of it. A 400 is never retried, because the same request
would fail again.

The reasons for the two providers are in records
[0053](./decisions/0053-openai-runs-on-the-responses-api.md) and
[0061](./decisions/0061-openai-compatible-hosts-run-on-chat-completions.md).
