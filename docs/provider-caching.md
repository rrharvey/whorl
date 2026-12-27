# Caching the front of the request

<!-- covers: packages/whorl/src/run/default.ts packages/anthropic/src/render.ts packages/openai/src/render.ts -->

Providers charge less for the front of a request when it matches the front of the one
before. An agent sends nearly the same request on every [step](./glossary.md#step), with a little more at
the end, so most of it can be read from the provider's cache at a fraction of the price.
Whorl sets this up for you. This page explains how, so you can read your cache figures and
avoid settings that make a request cost more.

Some providers need to be told where the unchanged front ends. The code that lays out the
request marks the place, because only it knows which part will stay the same. That code is
called the [assembly policy](./glossary.md#assembly-policy), and Whorl's own is `whorl/default`. Each
provider's [renderer](./glossary.md#renderer), the code that writes the request in that provider's format,
turns the marks into the provider's own.

Two things decide where the stable front ends: where the [slot](./glossary.md#slot) block sits, and whether
the policy dropped any old messages this step to fit the budget. The slot block is the
part of the request that holds slot content, the [host](./glossary.md#host) state the model sees beside the
messages. [`default-assembly-policy.md`](./default-assembly-policy.md) covers it.

The policy uses at most two marks, and each provider takes at least that many:

- **Anthropic** takes four, as `cache_control` on a content block.
- **OpenAI** takes four on GPT-5.6 and later, as `prompt_cache_breakpoint` on a content
  block. Earlier models refuse marks and cache on their own, so the OpenAI renderer
  leaves the marks out for them. [`openai.md`](./openai.md#caching) has the details.

## Where the marks go

| Slot block | Dropped messages this step | Marks                                                |
| ---------- | -------------------------- | ---------------------------------------------------- |
| After      | None                       | Last transcript message                              |
| After      | Some                       | End of the system prompt                             |
| In front   | None                       | End of the slot block, last transcript message       |
| In front   | Some                       | End of the slot block                                |
| Split      | None                       | End of the front slot block, last transcript message |

- **Slot block after, nothing dropped.** The next request is this one with new messages
  on the end, so everything through the last message is stable. Only the slot block is
  sent at full price.
- **Messages dropped.** Dropping rewrites the front of the transcript, so the mark moves
  back. A tool result kept by `keepNewestResults` does not change this, because the
  messages around it still go.
- **Slot block in front.** The policy bets that the slots hold still. When they do, the
  provider reads everything through the transcript from its cache. When they change, the
  transcript is cached again, and on Anthropic a cache write costs a quarter more than
  plain input. A host whose slots change on most steps should keep the [block](./glossary.md#block) after.
- **Slots split by `position`.** Slots that hold still go in front and slots that change
  go after. A change to a slot after the transcript costs only that block.

## Details

- What moves the mark is whether anything was dropped, never how much room is left.
- The mark lands on the last transcript block that came from a message, because the
  record names it by message id. An added error result for an unanswered tool call has
  no message behind it, so the mark goes before it.
- A slot block with no members renders nothing, so it gets the same marks either way.
- When there is nothing stable to name, the record carries no `cacheBreakpoint`.
- A change in the tools a step offers moves the front of the request at every provider,
  wherever the marks go, because providers put the tool list ahead of the conversation.
  Step settings and a [skill](./glossary.md#skill) that holds tools back both change it
  ([`skills.md`](./skills.md)).
- The rule reads only this step's layout, so a rebuild can place the marks without any
  other turn's record.
  [Record 0034](./decisions/0034-the-cache-mark-follows-this-steps-layout.md) covers the
  rules that lost.
