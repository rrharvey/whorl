# 0064. A step can require a reply that matches a schema

**Status:** proposed. Drafted on 2026-12-21 for
[#111](https://github.com/rrharvey/whorl/issues/111), to be reviewed before any code.

## Context

Hosts build classification, extraction and routing on replies their code reads. Today a
host asks for JSON in the prompt and hopes. All three providers Whorl targets can now
hold the model to a JSON Schema while it writes, each with its own field:

- **Anthropic Messages:** `output_config.format` with `type: "json_schema"`.
- **OpenAI Responses:** `text.format` with `type: "json_schema"`, a `name` and `strict`.
- **Chat Completions ([#109](https://github.com/rrharvey/whorl/issues/109)):**
  `response_format` with `type: "json_schema"`. Some hosts, DeepSeek among them, offer
  only `json_object`, which promises JSON of no particular shape.

Each still ends a reply off-schema on a refusal or a cut-off at the token limit.

## Decision

- **Where it is set.** `replySchema` sits on the agent definition, the turn and
  `stepSettings`, like `model`. It takes plain JSON Schema or a Standard Schema, as a
  tool's `inputSchema` does ([0054](./0054-tools-take-a-standard-schema-through-types-alone.md)).
  It shapes only the model's text. Tool calls on the same step are unaffected.
- **How it is sent.** Each renderer writes its provider's field. The Chat Completions
  provider takes `replyFormat: 'json-schema' | 'json-object'`, default `json-schema`.
  With `json-object` the host's prompt must describe the shape, and Whorl never writes it
  in.
- **What is recorded.** `context.assembled` states the schema in full beside the tools,
  so the dev tools and a rebuild see it. A request with no schema keeps its bytes.
- **How the reply is checked.** On the final step Whorl holds back the text deltas, as a
  guardrail does. It parses the text as JSON and, for a Standard Schema, runs its
  `validate`. Guardrails then judge the JSON text, and their result is checked again.
- **What a miss does.** A refusal fails the turn with `reply-refused`, and `StopReason`
  gains `refusal` so every adapter can say so. A cut-off, bad JSON or a failed check
  fails it with `reply-invalid`. A host that sets `replyRetries` gets that many retries
  first, each with a note naming the problems, sent the way a guardrail's note is. The
  rejected text stays off the conversation and is recorded `internal`.
- **What the host gets.** `TurnSucceeded.reply` holds the parsed value, typed from a
  Standard Schema's output. The conversation stores the JSON text.

## Consequences

- One setting works on every provider, and the request shows exactly what was asked.
- A schema step's reply reaches clients whole, never streamed.
- Plain JSON Schema is parsed but not validated by Whorl. The provider's constrained
  decoding covers it, except in `json-object` mode.
- Changing the schema between steps breaks a prefix cache on Anthropic.

## Options rejected

- **A forced "answer" tool whose arguments are the reply.** Some newer models refuse
  forced calls, and Anthropic turns thinking off for them. A host can still do this
  today with a strict tool and `endTurn`.
- **Whorl writing the schema into the prompt.** The text is the host's to word, and
  Whorl would be guessing per model.
- **Validating plain JSON Schema in Whorl.** It needs a validator dependency, and the
  providers already enforce the schema.
- **Passing an off-schema reply to the host as a success.** Every host would repeat the
  same checks.
