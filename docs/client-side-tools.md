# Tools the client runs

<!-- covers: packages/whorl/src/agent/tool.ts packages/whorl/src/agent/definition.ts packages/whorl/src/agent/conversation.ts packages/whorl/src/run/resume-turn.ts -->

Some tools can only run where the user is. A confirm dialog, a file picker or a location
lookup needs the browser, not the server. A client-side tool is a tool the model can call
that has no handler on the server. When the model calls it, the run pauses, the client
shows something to the user, and the client's answer carries the run on.

Declare one with `clientTool()` and put it in the agent's `tools` beside the tools built
with `tool()`. It takes a name, a description and an input schema, like any tool, but no
`run`. The model sees both kinds in the order the definition lists them, and cannot tell
them apart.

When the model calls a client-side tool, the run writes `run.paused` and stops. Nothing
waits in memory, so the server may restart while the user thinks. The client reads the
paused call from the stream, asks the user, and posts the answer to
`POST /runs/:id/tool-result`. The host then resumes the run from the log and records the
answer as the tool's result. Any calls the model asked for after it in the same step run
next, and the run goes on to its next step.

A call that gets no answer expires. `suspensionTimeoutMs` on the tool sets how long it may
wait. Left out, the agent's `assembly.defaultSuspensionTimeoutMs` applies, and below that
Whorl's own default.

Use a client-side tool when the answer must come from the user or the user's device. A
tool the server can run itself should be a normal tool, because a paused run costs the user
a step and the host a resume. To have a person say yes before a server tool runs, set
`needsApproval` on it ([`approving-tool-calls.md`](./approving-tool-calls.md)), because the
model could skip a confirm tool it calls itself.

## Declare it

<!-- docs-check setup
import { tool } from '@rharvey/whorl'
const saveNote = tool({
  name: 'save_note',
  description: 'Saves a note.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  run: () => 'saved',
})
-->

```ts
import { clientTool, defineAgent } from '@rharvey/whorl'

const confirm = clientTool({
  name: 'confirm',
  description: 'Asks the user to confirm an action. Answers yes or no.',
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string' } },
    required: ['question'],
  },
  suspensionTimeoutMs: 10 * 60_000,
})

export const notes = defineAgent({
  model: 'claude-sonnet-5-5',
  systemPrompt: 'Take notes. Confirm before you delete one.',
  tools: [saveNote, confirm],
})
```

## Answer it in the browser

The browser client's state names the paused call in `activeRun.pausedToolCallId`.
Answer it with `answerToolCall`:

<!-- docs-check setup
import { createConversationClient } from '@rharvey/whorl/browser'
const client = createConversationClient({ baseUrl: '/whorl', conversationId: 'conv_1' })
declare const window: { confirm(message: string): boolean }
-->

```ts
client.subscribe((state) => {
  const paused = state.activeRun?.pausedToolCallId
  const call = state.pendingToolCalls.find((pending) => pending.toolCallId === paused)
  if (paused === undefined || call?.arguments?.kind !== 'inline') return
  const { question } = JSON.parse(call.arguments.data)
  const yes = window.confirm(String(question))
  void client.answerToolCall(paused, { content: yes ? 'yes' : 'no' })
})
```

The browser receives a client-side tool's arguments because the page needs them to run it.
Everyone who may read the conversation receives them too. Set `showArguments: false` on a
tool whose arguments they must not see.

The user can also stop the run in place of answering. `cancelActiveRun` gives the call an
error result and ends the run, and the user's next message starts a new one.

## Answer it from a script or a test

`startConversation` returns a reply whose `result.status` is `'suspended'` when the run
pauses. `answer` takes the run id, the call id and the result, and carries the run on:

<!-- docs-check setup
import { startConversation, type AgentDefinition, type ModelProvider } from '@rharvey/whorl'
declare const notes: AgentDefinition
declare const provider: ModelProvider
-->

```ts
const chat = await startConversation(notes, provider)
const paused = await chat.send('Delete my shopping note')
if (paused.result.status === 'suspended') {
  const reply = await chat.answer(paused.runId, paused.result.toolCallId, { content: 'yes' })
  console.log(reply.text)
}
await chat.close()
```

[`client-protocol.md`](./client-protocol.md) describes the pause on the stream and the
`tool-result` route for a client in another language.
