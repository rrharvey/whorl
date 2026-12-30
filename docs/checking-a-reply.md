# Checking a reply before it is sent

<!-- covers: packages/whorl/src/run/guardrail.ts -->

Sometimes your code should read what the model wrote before the user does. A weather app might
refuse any reply with a link in it, because a web page a tool fetched could have talked the model
into adding one. A [guardrail](./glossary.md#guardrail) is a function you write that makes that
check. It can let a reply through, change it, or ask the model to write it again.

The cost is streaming. The user can't watch a checked reply appear word by word, because your code
has to read all of it first.

For a reply in a fixed shape, use a [reply schema](./structured-replies.md). To stop a tool from
running, use [approval](./approving-tool-calls.md).

## The four answers

You list guardrails on the agent. For each reply, Whorl hands the finished text to your `check`
function, which gives one of four answers:

- **`allow`** sends the text as it is.
- **`replace`** sends your own text in its place.
- **`edit`** sends the text with parts changed.
- **`retry`** asks the model to write it again, with a note from you.

When a check changes a reply, the log keeps what the model really wrote, and only you can see it.
The conversation holds the text you chose, so the model never reads its own refused words on a later
turn.

## Writing one

<!-- docs-check setup
import type { Guardrail } from '@rharvey/whorl/run'
-->

```ts
const noLinks: Guardrail = {
  id: 'no-links',
  version: '1', // change it when the rules change
  check: ({ text }) =>
    /https?:\/\//.test(text)
      ? { verdict: 'replace', text: 'Rain is likely by noon.', reasons: ['link'] }
      : { verdict: 'allow' },
}
```

Add it to the agent as `guardrails: [noLinks]`.

`check` also gets the tool calls the model asked for, the conversation so far with every tool
result, and your own `host` value. It may be async. The user waits while it runs, so a slow check
can [say what it is doing](./react.md#show-what-your-agent-is-doing) with `progress`. `reasons` are
saved for you to read later.

**`covers`** picks the [steps](./glossary.md#step) to check. For example,
`covers: (step) => step.toolCalls.length > 0` checks only replies written after a tool was called.
Text on the other steps streams as usual.

**If `check` throws,** the turn fails with `guardrail-failed` and nothing the model wrote on that
step is sent.

## Asking the model to try again

<!-- docs-check setup
import type { Guardrail } from '@rharvey/whorl/run'
-->

```ts
const noLinks: Guardrail = {
  id: 'no-links',
  version: '2',
  maxRetries: 1,
  check: ({ text }) =>
    /https?:\/\//.test(text)
      ? {
          verdict: 'retry',
          note: 'Answer without a link. Say what the forecast page said in your own words.',
          reasons: ['link'],
          fallback: { verdict: 'replace', text: 'Rain is likely by noon.' },
        }
      : { verdict: 'allow' },
}
```

The model gets your note at the end of its next request. It doesn't see the text you refused, so
write a note that makes sense without it. The model trusts the note as coming from your app, so
never copy the model's or a user's words into it.

`fallback` is used when there can't be another try: when `maxRetries` is used up, when the turn has
reached `maxSteps`, or when the reply also asked for tools. Each retry is a full model call, and the
default is 1.

## Several checks

Checks run in the order you list them, and each one reads what the one before it let through. A
`replace`, a retry or an error stops the rest. Put a check that can replace the whole reply first.
Two checks can't share an `id`.

## A tool's ending

A tool can [end the turn with its own text](./ending-a-turn-from-a-tool.md). Whorl doesn't check
that text unless a guardrail sets `checksEndTurn: true`, because your code wrote it. Set it when a
tool passes on words from somewhere else, such as a web page's summary. `check` then gets
`subject: 'ending'`. If the check refuses the text, the model writes the answer.

## A check that calls a model

Your check may ask a small model whether a reply is safe. Whorl doesn't see that call, so
[record its cost yourself](./host-records.md) with the `runId` and `stepId` your check is given.

## Seeing what happened

Each check writes a `guardrail.evaluated` event with its verdict, your reasons, how long it took,
and the text it held back. The browser never gets it. In the [inspector](./devtools-inspector.md),
open a model call's Response.

The reasons for these choices are in records
[0045](./decisions/0045-guardrails-run-as-an-ordered-chain.md),
[0046](./decisions/0046-a-guardrail-retry-sends-a-note-never-the-draft.md) and
[0047](./decisions/0047-a-guardrail-checks-a-tools-ending-only-when-it-opts-in.md).
