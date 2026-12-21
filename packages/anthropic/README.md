# @rharvey/whorl-anthropic

Claude models for [Whorl](https://www.npmjs.com/package/@rharvey/whorl), through Anthropic's
Messages API. It turns the context Whorl assembles into a Messages request, streams the
answer back, and retries the errors the API marks as retriable.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-anthropic
```

```ts partial
import { createAgent } from '@rharvey/whorl'
import { anthropicProvider, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'

export default createAgent({
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
})
```

[Start here](https://github.com/rrharvey/whorl/blob/main/docs/start-here.md) walks through a first agent, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-anthropic.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
