# Asking for a reply in a set shape

<!-- covers: packages/whorl/src/run/reply.ts packages/anthropic/src/render.ts packages/openai/src/render.ts -->

Some agents answer code, not people. A notes app that sorts each new note into a folder
wants `{ "folder": "recipes" }`, never a sentence about recipes. A reply schema gives
the [host](./glossary.md#host) that. Set `replySchema` on the agent, the
[turn](./glossary.md#turn) or one [step](./glossary.md#step), and the model's reply has
to be JSON that matches it. The turn's result carries the parsed value as `reply`.

The schema is plain JSON Schema, or a schema from a library that implements Standard
Schema, such as Zod, Valibot or ArkType. Each provider gets it in its own field, and the
provider holds the model to the shape while it writes. The step's
[context record](./glossary.md#context-record) states the schema, so the dev tools show
exactly what was asked.

A reply can still miss the shape. The model may refuse, or stop at the output token
limit. So Whorl holds the step's text back from clients until the model is done. Then it
parses the text as JSON, and checks it with the schema when the schema is a Standard
Schema. A reply that misses fails the turn with `reply-invalid`, or `reply-refused` when
the model refused. Set `replyRetries` to have Whorl ask the model to write the reply
again first, with a note that says what was wrong.

The schema shapes only the model's text. A step can still call tools, and the reply the
model writes after the results is the one that is checked.
[Record 0064](./decisions/0064-a-step-can-require-a-reply-that-matches-a-schema.md)
explains the choices.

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

- **Close every object.** Each object in the schema needs `additionalProperties: false`,
  because every provider refuses an open one. Whorl checks this when the agent is
  defined, and when a turn or a step names a schema, so a mistake shows up at startup.
- **On one step only.** `stepSettings` can return `replySchema` for a single step. Its
  schema replaces the turn's for that step. A turn whose last step classifies sets it
  there, and its other steps answer in free text
  ([Choosing settings per step](./step-settings.md)).
- **With a schema library.** Pass the library's schema itself. Whorl sends the JSON
  Schema the library describes, and the turn's `reply` takes the schema's output type
  when you call `runTurn` directly.

## What each provider is sent

| Provider           | Field                                                       |
| ------------------ | ----------------------------------------------------------- |
| Anthropic Messages | `output_config.format`, `type: "json_schema"`               |
| OpenAI Responses   | `text.format`, `type: "json_schema"`, named `reply`, strict |

A request with no schema has no such field, so its bytes are the same as before reply
schemas existed. On Anthropic, a step whose schema differs from the step before starts a
new prompt cache, because the API caches the format with the prompt.

## How the reply is checked

The check runs on a step that answers with no tool calls. Text the model writes beside a
tool call is not the reply, so it is not checked.

- **Held back.** The step's text reaches clients whole, once checked, the way a
  [guardrail](./glossary.md#guardrail)'s step does. A reply that misses is never streamed.
- **Parsed.** The text must parse as JSON. A reply cut off at the output token limit
  misses, whatever it holds, because the provider stopped holding it to the shape.
- **Validated.** A Standard Schema's `validate` runs on the parsed value, and `reply` is
  what it returns. Plain JSON Schema is parsed and not validated, because the provider
  already enforced it and a validator would be one more dependency.
- **After the guardrails.** Guardrails judge the JSON text. A guardrail that replaces or
  edits it wrote new text, so that text is checked again. A miss there fails the turn,
  with no retry, because the host's own code wrote it.

The conversation stores the JSON text as the assistant's message, so a later turn's
model reads what it wrote. A turn that a tool ended
([Ending a turn from a tool](./ending-a-turn-from-a-tool.md)) has no `reply`, because the
host wrote that text.

## When a reply misses

The text stays off the conversation. The step's `model.response.completed` event keeps
it as `invalidReply`, with a `problem` that says what was wrong, tagged `internal` so no
client is ever sent it.

- **A refusal** fails the turn with `reply-refused`. Asking again rarely helps, so it is
  never retried. `StopReason` says `refusal` when the provider reports one.
- **Any other miss** fails the turn with `reply-invalid`, unless `replyRetries` has room
  and the run has a step left. Then the next step runs from the same messages, with a
  note at the end of the request that names the problem. The note is recorded on
  `context.assembled` beside the guardrails' notes, under the id `reply-schema`, so a
  guardrail may not use that id.

`replyRetries` counts per turn and defaults to 0. A resumed run counts the retries the
log shows before the pause.
