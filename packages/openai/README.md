# @rharvey/whorl-openai

OpenAI models for [Whorl](https://www.npmjs.com/package/@rharvey/whorl), through the
Responses API. It turns the context Whorl assembles into a Responses request and streams the
answer back, with nothing stored on OpenAI's side.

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

[The OpenAI page](https://github.com/rrharvey/whorl/blob/main/docs/openai.md) covers models, settings and token counts, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-openai.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
