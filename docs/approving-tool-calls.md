# Approving a tool call before it runs

<!-- covers: packages/whorl/src/tools/execute.ts packages/whorl/src/agent/tool.ts packages/whorl/src/run/loop.ts packages/whorl/src/run/resume-turn.ts packages/whorl/src/run/resume.ts packages/whorl/src/http/host.ts packages/whorl/src/browser/client.ts -->

Some tools should run only after a person says yes, such as a tool that deletes a note,
sends an email or spends money. Set `needsApproval` on such a tool, and Whorl stops the
[run](./glossary.md#run) before the call starts and waits for a person to decide. The
model cannot skip the check, because it is part of the tool and not something the model
chooses to call.

`needsApproval: true` asks before every call. A function asks only when it answers
`true`, so a payment tool can ask only above a set amount. The function gets the call's
arguments and the same context the tool's `run` gets.

When a call needs approval, the run writes `run.paused` with `waitingFor: "approval"` and
stops. Nothing waits in memory, so the server may restart while the person thinks, the
same as for a [client-side tool](./client-side-tools.md). The client shows the call's
name and arguments, and sends the decision. A yes writes `tool.call.authorized` and runs
the tool on the server. A no writes `tool.call.denied` with code `declined`, and the
model reads an error result that says the person declined, with their reason when they
gave one. Either way the run goes on to its next step.

Every decision is on the [log](./glossary.md#log). The event's
[principal](./glossary.md#principal) says who decided, and the audit trail keeps both
events. Use approval for a tool the server runs. A tool whose answer comes from the user
or their device is a client-side tool instead.

## Mark a tool

<!-- docs-check setup
import { defineAgent } from '@rharvey/whorl'
-->

```ts
import { tool } from '@rharvey/whorl'

const deleteNote = tool({
  name: 'delete_note',
  description: 'Deletes a note by its title.',
  inputSchema: {
    type: 'object',
    properties: { title: { type: 'string' } },
    required: ['title'],
  },
  effectful: true,
  honorsIdempotencyKey: true,
  needsApproval: true,
  run: ({ title }) => `Deleted the note ${String(title)}.`,
})

export const notes = defineAgent({
  model: 'claude-sonnet-5-5',
  systemPrompt: 'Take notes for the user.',
  tools: [deleteNote],
})
```

To ask only for some calls, pass a function. It may be async, so it can look something
up first:

```ts
import { tool } from '@rharvey/whorl'

const transfer = tool({
  name: 'transfer',
  description: 'Moves money between two of the user’s accounts.',
  inputSchema: {
    type: 'object',
    properties: { amount: { type: 'number' } },
    required: ['amount'],
  },
  effectful: true,
  honorsIdempotencyKey: true,
  needsApproval: ({ amount }) => typeof amount !== 'number' || amount > 100,
  run: () => 'Done.',
})
```

A call the function lets through writes `tool.call.authorized` with `decidedBy: "policy"`,
so the audit trail shows the check ran. A function that throws fails the call with code
`approval-check-failed`, and the tool does not run. With a Standard Schema such as Zod,
the function gets the checked arguments, and a call whose arguments fail the schema does
not ask, because `run` refuses it anyway.

## Decide in the browser

The browser client's `activeRun.pausedFor` says what a paused run waits for. When it is
`approval`, `pendingToolCalls` holds the call's name and arguments to show the person. The
call stays there through a dropped connection.
Send the answer with `decideToolCall`:

<!-- docs-check setup
import { createConversationClient } from '@rharvey/whorl/browser'
const client = createConversationClient({ baseUrl: '/whorl', conversationId: 'conv_1' })
declare const window: { confirm(message: string): boolean }
-->

```ts
client.subscribe((state) => {
  const run = state.activeRun
  if (run?.pausedFor !== 'approval' || run.pausedToolCallId === undefined) return
  const call = state.pendingToolCalls.find((pending) => pending.toolCallId === run.pausedToolCallId)
  const args = call?.arguments?.kind === 'inline' ? call.arguments.data : '(not shown)'
  const yes = window.confirm(`Let the assistant run ${call?.name ?? 'this tool'}? ${args}`)
  void client.decideToolCall(
    run.pausedToolCallId,
    yes ? { approved: true } : { approved: false, reason: 'Not now.' },
  )
})
```

A client in another language posts to `POST /runs/:id/tool-decision`, which
[`client-protocol.md`](./client-protocol.md#following-a-run) describes.

The person can also stop the run in place of deciding. `cancelActiveRun` ends it, and the
call never runs. The model reads on its next turn that the run was stopped.

## Choose what the person sees

A tool with `needsApproval` sends its arguments to the browser, because nobody can approve
a call they cannot read. They are the arguments on the log, the same ones the tool runs
with. The model wrote them, so show them as text and never as HTML.

`showArguments` on the tool overrides that. Set it to `false` when the arguments hold
something the person must not see, and have the page say what it can. Set it to `true` on a
tool that needs no approval to let the page show what it is doing.

- **Everyone who may read the conversation sees the arguments**, and not only the person
  who decides. [`canAccess`](./access-control.md) says who that is.
- **Every call to the tool is treated alike.** When `needsApproval` is a function, the
  calls it lets through show their arguments too.
- **A change covers old conversations**, because the host reads the setting each time it
  sends an event.
- **Results stay hidden**, and so do arguments tagged `internal` or `secret`.

## Decide from a script or a test

A reply's `result.status` is `'suspended'` and its `waitingFor` is `'approval'` when the
run waits for a decision. `decide` takes the run id, the call id and the decision:

<!-- docs-check setup
import { startConversation, type AgentDefinition, type ModelProvider } from '@rharvey/whorl'
declare const notes: AgentDefinition
declare const provider: ModelProvider
-->

```ts
const chat = await startConversation(notes, provider)
const paused = await chat.send('Delete my shopping note')
if (paused.result.status === 'suspended' && paused.result.waitingFor === 'approval') {
  const reply = await chat.decide(paused.runId, paused.result.toolCallId, { approved: true })
  console.log(reply.text)
}
await chat.close()
```

A host that runs turns itself calls `resumeTurn` with a `decision` in place of a
`result`. A run waiting for approval refuses a `result`, and a run waiting for a result
refuses a `decision`, each with code `wrong-answer`.

## What to expect

- **One call at a time.** The run pauses at the first call that needs approval. Calls
  before it have already run. Once the person decides, the calls the model asked for
  after it in the same step run, in order, and the run pauses again at the next one that
  needs approval. The model takes its next step only when every call in the step has a
  result.
- **A wait expires.** The deadline is the tool's `suspensionTimeoutMs`, else the agent's
  `assembly.defaultSuspensionTimeoutMs`, else one hour, measured from `run.paused`. An
  expired call writes `tool.call.expired`, and the run fails.
- **A call that asks never runs beside others.** A `concurrent` tool that needs approval
  runs alone, so a pause never leaves calls half done
  ([Running tool calls at the same time](./running-tools-at-once.md)).
- **A replay never asks.** An eval answers every call from its recording, so no run
  under a replay pauses for approval.
- **The answer is checked against the log.** The run must be paused on that call and
  waiting for a decision, and the call's arguments on the log cannot change, so a yes
  approves only what the person was shown. Who may send a decision is the host's
  identity resolver's call, the same as for every other route
  ([`hosting.md`](./hosting.md)).

[Record 0062](./decisions/0062-a-call-that-needs-approval-pauses-before-it-starts.md)
gives the reasons behind these choices, including why a decision is not signed.
[Record 0075](./decisions/0075-people-see-the-arguments-they-answer-for.md) covers what the
person sees.
