# Getting replies as JSON

<!-- covers: packages/whorl/src/run/reply.ts packages/anthropic/src/render.ts packages/openai/src/render.ts -->

Some agents answer code and not people. A notes app that sorts each note into a folder wants
`{ "folder": "recipes" }`, and a sentence about recipes is no use to it. Set `replySchema` on the
agent, and every reply is JSON in the shape you describe. You get it back already parsed, as
`reply`.

The schema can be plain JSON Schema, or come from a library such as Zod, Valibot or ArkType. The
model service is given the schema and holds the model to it while it writes.

A reply can still go wrong. The model may refuse to answer, or run out of tokens halfway. So Whorl
waits for the whole reply and checks it. One that doesn't fit is never shown to a user, and the turn
fails with `reply-invalid`. Set `replyRetries` to have Whorl ask the model again first, with a note
about what was wrong.

The schema shapes only the final answer. The model can still call tools on the way there, and
whatever it writes beside a tool call isn't checked.

## Setting a schema

<!-- docs-check setup
import { defineAgent } from '@rharvey/whorl'
-->

```ts
const sorter = defineAgent({
  model: 'small-model',
  systemPrompt: 'Pick the folder this note belongs in.',
  replySchema: {
    type: 'object',
    properties: { folder: { enum: ['recipes', 'travel', 'work'] } },
    required: ['folder'],
    additionalProperties: false,
  },
  replyRetries: 1,
})
```

- **Every object needs `additionalProperties: false`,** nested ones included, because model services
  refuse a schema without it. Whorl checks this when your program starts.
- **To ask for JSON on one step only,** return `replySchema` from
  [`stepSettings`](./step-settings.md). An agent can look things up first and answer in JSON at the
  end.
- **With Zod and similar,** pass the schema itself. If you call `runTurn` directly, `reply` has the
  schema's type.

## What is checked

1. The text must be valid JSON. A reply cut off by the token limit never passes.
2. A schema from a library also checks the values. Plain JSON Schema isn't checked again, because
   the model service already held the model to it.
3. Your [guardrails](./checking-a-reply.md) run before this. If one changes the text, the new text
   is checked too, and a miss there fails the turn with no retry.

Checking means the reply doesn't stream. The user's app gets it whole.

## When a reply doesn't fit

- **The model refused:** the turn fails with `reply-refused`. Whorl doesn't ask again, because that
  rarely helps.
- **Anything else:** Whorl asks again if `replyRetries` allows it. After that, the turn fails with
  `reply-invalid`.

The bad reply is kept in the log, on the step's `model.response.completed` event, with the reason.
The [inspector](./devtools-inspector.md) shows it, and the user's app never gets it.

If [a tool ended the turn](./ending-a-turn-from-a-tool.md), there is no `reply`, because your code
wrote that text.

Not every host can hold a model to a schema. For those, see
[`replyFormat`](./openai.md#ollama-groq-and-other-hosts). The reasons are in
[record 0064](./decisions/0064-a-step-can-require-a-reply-that-matches-a-schema.md).
