# 0053. OpenAI runs on the Responses API, with nothing stored at OpenAI

**Status:** accepted. Recorded on 2026-12-06, when `@rrharvey/whorl-openai` was added.

## Context

Whorl had one provider package, for Anthropic. A host that wanted OpenAI's models had no
way to run them. OpenAI offers two text APIs, Chat Completions and Responses, and a
provider package targets one.

## Decision

`@rrharvey/whorl-openai` targets the Responses API, and sends every request with
`store: false`. The adapter keeps the response's item list, reasoning included, in the
node's opaque reasoning block, and the renderer sends it back in its original order.
The adapter translates OpenAI's usage into Whorl's counts, so `inputTokens` leaves out
the cached tokens that OpenAI counts inside its input figure.

## Consequences

- Tool calls work on every current OpenAI model, with reasoning on.
- Each request carries the whole conversation, so the dev tools can rebuild it from the
  record and check its hash, as they do for Anthropic.
- OpenAI keeps no copy of the conversation, and `previous_response_id` is never used.
- The renderer needs a list of the models that refuse explicit cache marks. The list
  holds only old models, so it never needs a new entry.
- Servers that copy only Chat Completions, such as many local model servers, are not
  reached. A second renderer for them can be its own package.

## Options rejected

- **Chat Completions.** On GPT-6 models it cannot call tools at all, and since GPT-5.4 it
  cannot call tools with reasoning on. An agent harness needs both.
- **`store: true` with `previous_response_id`.** Each request would depend on state held
  at OpenAI, so a request could not be rebuilt from Whorl's record, and a conversation
  deleted from Whorl would live on there.
- **Storing token counts exactly as OpenAI reports them.** The price code and the dev
  tools add the three input counts, so cached tokens would be counted twice. A price
  sheet could work around it only with negative rates.
- **No explicit cache marks.** OpenAI's automatic caching would place the writes, and
  Whorl's policy, which knows where the stable front of the request ends, would have no
  say over where the write price is paid.
