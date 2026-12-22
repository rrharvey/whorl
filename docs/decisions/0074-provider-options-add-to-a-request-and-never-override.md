# 0074. Provider options add to a request and never override Whorl's settings

**Status:** proposed on 2026-12-22 for
[#119](https://github.com/rrharvey/whorl/issues/119). No code is written yet.

## Context

`ModelSettings` holds the settings every provider shares. A setting only one provider
has, such as OpenAI's `verbosity`, cannot be sent without copying the renderer.

The issue also asked whether `xhigh` and `max` are one provider's words. They are not:
OpenAI, Anthropic and OpenRouter all take both.

## Decision

**A `providerOptions` field on `modelSettings`, keyed by provider id.** The names inside are the
provider's own, so its API docs are the reference.

```ts partial
modelSettings: {
  maxOutputTokens: 4096,
  effort: 'medium',
  providerOptions: {
    openai: { text: { verbosity: 'low' } },
    anthropic: { thinking: { display: 'summarized' } },
  },
}
```

- **Each renderer reads only its own key** and merges it into the request. Steps can then
  switch providers with one block of settings.
- **An option Whorl already controls fails the step before the call.** Setting `top_p` here
  instead of `topP` would leave the record saying one thing and the request another. The
  same goes for messages, tools, and anything that makes the provider add text the log
  does not hold, such as `previous_response_id`.
- **The provider judges the rest.** It answers a bad option with its own error.
- **`Effort` keeps its five names and gains `minimal`,** which some Gemini models take.

## Consequences

- No existing setting changes, and a request with no options keeps its exact bytes. So
  renderer versions stay, and the dev tools can still check older steps.
- The record, the hash, step settings and eval variants already carry `modelSettings`, so they
  carry the options too. The dev tools mark options whose key the step did not use.
- Options are stored in the log, so they must never hold a credential.
- Settings sent as HTTP headers stay out, because the hash covers only the body.

## Options rejected

- **Options win over Whorl's settings.** The recorded model or limit could then be wrong,
  and cost with it.
- **A typed list of options per provider.** Each new provider setting would wait for a
  Whorl release.
- **Options on the provider object.** They would miss the record, so a rebuild would fail.
- **Renaming `xhigh` and `max`.** It would break hosts to replace words the providers share.
