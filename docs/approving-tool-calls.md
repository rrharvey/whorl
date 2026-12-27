# Asking a person before a tool runs

<!-- covers: packages/whorl/src/tools/execute.ts packages/whorl/src/agent/tool.ts packages/whorl/src/run/loop.ts packages/whorl/src/run/resume-turn.ts packages/whorl/src/run/resume.ts packages/whorl/src/http/host.ts packages/whorl/src/browser/client.ts -->

Some tools shouldn't run on the model's word alone, such as one that sends an email, deletes
something or spends money. Set `needsApproval` on the tool, and Whorl stops before the call and
waits for a person to say yes.

Your app shows the person what the tool is about to do and sends their answer. On a yes, the tool
runs. On a no, it doesn't, and the model is told the person declined. Either way the model then
carries on.

The model can't get around this. The check belongs to the tool, so it happens even when a web page
has tricked the model into asking.

## How the wait works

- **You choose when to ask.** Use `needsApproval: true` for every call, or give a function that
  decides from the call. A payment tool might ask only above a certain amount.
- **Nothing has to keep running** while the person decides. The turn is paused and saved, so your
  server can restart.
- **The answer is kept.** Who decided is saved with it, and goes in the [audit
  trail](./event-log.md#the-audit-trail). If the person gave a reason for a no, the model reads it.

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

To ask only sometimes, give a function that gets the arguments and the tool's `context`. It may be
async:

```ts partial
needsApproval: ({ amount }) => typeof amount !== 'number' || amount > 100,
```

Make it ask when it isn't sure, as this one does when the amount is missing. If the function throws,
the tool doesn't run.

## Decide in the browser

In React, use [`pausedToolCall`](./react.md#answer-a-tool-that-waits-for-the-user). With the plain
browser client:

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

The person can also stop the turn with `cancelActiveRun`. The tool then never runs.

In `whorl-dev`, Approve and Decline are in the inspector, under "Waiting for an answer".

## Choose what the person sees

The person sees the exact arguments the tool will run with. The model wrote them, so show them as
text and never as HTML.

- **Everyone who can read the conversation sees them too,** and anyone who can write to it can
  decide. [Who can open a conversation](./access-control.md) is up to you.
- **Set `showArguments: false`** when they hold something people shouldn't see.
- **Set `showArguments: true`** on a tool that needs no approval, to show the user what it is doing.
- **Results are never sent to the browser.**

## Decide from a script or a test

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

## What to expect

- **One question at a time.** If the model asks for several tools in one step, the turn pauses at
  the first that needs a yes. The ones before it have already run. The rest wait.
- **A question runs out after an hour,** and the turn then fails. Change that with
  `suspensionTimeoutMs` on the tool.
- **An [eval](./evals.md) never asks,** because it reuses recorded results and runs no tools.

The reasons are in records
[0062](./decisions/0062-a-call-that-needs-approval-pauses-before-it-starts.md) and
[0075](./decisions/0075-people-see-the-arguments-they-answer-for.md).
