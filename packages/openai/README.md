# @rharvey/whorl-openai

OpenAI models for [Whorl](https://www.npmjs.com/package/@rharvey/whorl), and every host that
copies OpenAI's API. It holds two providers:

- **`openaiProvider()`** for OpenAI's own models, through the Responses API, with nothing
  stored on OpenAI's side.
- **`chatCompletionsProvider()`** for any other host that speaks Chat Completions: Ollama,
  LM Studio, vLLM, Groq, OpenRouter, DeepSeek and the like.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-openai
```

```ts partial
import { createAgent } from '@rharvey/whorl'
import { DEFAULT_MODEL, openaiProvider } from '@rharvey/whorl-openai'

export default createAgent({
  provider: openaiProvider(), // reads OPENAI_API_KEY
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
})
```

```ts partial
import { createAgent } from '@rharvey/whorl'
import { chatCompletionsProvider } from '@rharvey/whorl-openai'

export default createAgent({
  provider: chatCompletionsProvider({ providerId: 'ollama', baseURL: 'http://localhost:11434/v1' }),
  model: 'qwen3.5:9b',
  systemPrompt: 'You are a concise assistant.',
})
```

[The OpenAI page](https://github.com/rrharvey/whorl/blob/main/docs/openai.md) covers OpenAI's
models, [the hosts page](https://github.com/rrharvey/whorl/blob/main/docs/openai.md#ollama-groq-and-other-hosts)
covers every other host, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-openai.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
