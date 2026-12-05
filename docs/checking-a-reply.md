# Checking a reply before it is sent

A [guardrail](./glossary.md#guardrail) is host code that checks a [step](./glossary.md#step)'s final text before the client sees it or the
conversation stores it. A weather app might refuse any reply that holds a link, because a
forecast page in a tool result could talk the model into writing one. The [host](./glossary.md#host) passes a
`Guardrail` with the [run](./glossary.md#run).

On a covered step the loop holds back the text [deltas](./glossary.md#delta). Once the model has answered, the
loop hands the whole text to `check`, along with the calls the model asked for beside it
and the [path](./glossary.md#path) the step was assembled from. The verdict is `allow`, `replace` or `edit`. An
allow stores and sends the text as the model wrote it. A replace sends a text the host
wrote in its place. An edit sends the model's text with parts taken out or changed.

Every check writes `guardrail.evaluated`, an allow as much as a refusal. On a replace or an edit the [event](./glossary.md#event) keeps what
the model wrote, tagged `internal` so no client is ever sent it. The [conversation](./glossary.md#conversation) holds
only the text the guardrail chose, so a later turn never reads the withheld text.

The cost is streaming. A covered step's text reaches the client whole, once checked. A
host that wants streaming on some steps covers only the others, through `covers`.

A text a tool result ends the [turn](./glossary.md#turn) with is not checked. The host wrote that text itself,
so there is no model output to judge.

## Declaring one

<!-- docs-check setup
import type { Guardrail } from '@rrharvey/whorl-run'
-->

```ts
const noLinks: Guardrail = {
  id: 'no-links',
  version: '2',
  covers: (step) => step.toolCalls.length > 0,
  check: ({ text }) =>
    /https?:\/\//.test(text)
      ? { verdict: 'replace', text: 'Rain is likely by noon.', reasons: ['link'] }
      : { verdict: 'allow' },
}
```

`id` and `version` go on every `guardrail.evaluated`, so a [log](./glossary.md#log) says which check ran and
under which rules. Bump the version when the rules change, the way a prompt's version is
bumped.

`covers` gets the same context `stepSettings` gets: the step index, the names of the tool
calls the run has asked for so far, and the path. It is asked once per step. `resumeTurn`
asks it with a context rebuilt from the log, so a resumed run covers the same steps as the
live run. Left out, every step is covered.

`runTurn`, `resumeTurn`, `replayRun`, `replayCase` and `createHttpHost` all take
`guardrail`. `agentRunOptions` never sets it. A check is host code, often one that records
why it refused in the host's own tables, so a host adds it beside the spread the way it
adds [hooks](./glossary.md#hook).

## What the check reads

`check` receives the conversation's scope, the run id, the step id, the step index, the
text, the calls the model asked for beside it, and the path. The text is every inline part of the response
joined in order. Every tool result of the turn so far is on the path as a `tool` node, so a
check that needs to know what a tool returned reads it there.

A step with no text has nothing to judge. The loop asks no check and writes no event for
it. A step that had to call a tool and called none is not checked either. Its text never
becomes a message, and the loop records it on `model.response.completed` alone.

A check may be async. A check that throws still writes `guardrail.evaluated`, with the
verdict `error`, so the log shows the check ran and what it was given. The loop then fails
the step with the code `guardrail-failed`, and nothing the model wrote on that step is
stored or sent.

## What the log holds

| Verdict   | The assistant message                                   | `guardrail.evaluated`                 |
| --------- | ------------------------------------------------------- | ------------------------------------- |
| `allow`   | The model's text, appended with `initiator: model`      | `verdict: allow`                      |
| `replace` | The guardrail's text, appended with `initiator: system` | `verdict`, `reasons`, `withheld` text |
| `edit`    | The guardrail's text, appended with `initiator: system` | `verdict`, `reasons`, `withheld` text |
| `error`   | Nothing. The step fails with `guardrail-failed`         | `verdict: error`, `withheld` text     |

Every `guardrail.evaluated` also says what the check was given, by id. `headNodeId` is the
last node of the path it read. `toolCallIds` names the calls the model asked for beside
the text. `durationMs` is how long `check` took. On an allow, the text the check judged is
the assistant message itself, so the event does not copy it.

An empty `text` on a replace or an edit sends no text at all. That suits text beside a tool
call, which is not the reply. The message keeps its tool calls and its reasoning either
way.

The event is staged after `model.response.completed` and before the assistant message, on
the run's stream, with the step's refs. `reasons` holds the short codes the host gave, such
as `link` or `phone`, as written. The client [projection](./glossary.md#projection) drops the event, because it holds
the withheld text and the host's reasons. A client reads the result on the assistant
message alone.

A [stream](./glossary.md#stream) that breaks on a covered step leaves no text in the conversation, because the
user read none of it and nothing checked it. `model.response.failed` still keeps the
partial text, tagged `internal`. A half-streamed tool call still becomes part of the
interrupted message, the same as on a step with no guardrail.

## A check that calls a model

A check is host code, the same as a tool's handler. A weather host might ask a small model
whether a reply reads as medical advice. Whorl does not see that call, so the log holds no
`model.*` event for it, and the metrics count none of its tokens. The rule is the same as
for a tool's own model calls ([`what-whorl-records.md`](./what-whorl-records.md)). The log
keeps what the harness observes, and the host keeps the rest.

The host keeps its own record of the call and keys it by `runId` and `stepId` from the
check's input. Every event of the step carries that `stepId`, `guardrail.evaluated`
included, so a report joins the host's row to the check's verdict. The time the call took
is inside the event's `durationMs`, because the loop times the whole check.

## Replay

A [replay](./glossary.md#replay) passes the same guardrail to the run it makes. The check is host code that reads
only what it is handed, so it judges the replayed model text by the same rules it judged
the recorded text by. The replay's own `guardrail.evaluated` events say what this run's
check decided, and a comparison of the two runs shows where the verdicts differ.

## One seam or two

A tool result that ends the turn ([`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md))
and a guardrail both put text the host wrote where a model's would be. They stayed two
seams. A tool result decides before the model writes anything, and it saves a model call.
A guardrail decides after the model wrote, from what it wrote. Each has the one input the
other lacks.
