# Tools that run in the browser

<!-- covers: packages/whorl/src/agent/tool.ts packages/whorl/src/agent/definition.ts packages/whorl/src/agent/conversation.ts packages/whorl/src/run/resume-turn.ts -->

Some tools can only work where the user is. Asking a question, picking a file or finding the user's
location needs the browser and not your server. A client-side tool is one the model can call like
any other, and the user's page does the work.

You declare it with `clientTool()`, which takes a name, a description and an input schema, and no
`run` function. When the model calls it, Whorl pauses the turn. Your page sees the waiting call,
does what it needs to, and sends the result. The turn then carries on.

Nothing has to keep running while the user thinks. Your server can even restart, because the waiting
call is saved. If nobody answers within an hour, the turn fails. Change that with
`suspensionTimeoutMs` on the tool.

If your server can do the work, use a normal tool, which is faster. If you want a person to say yes
before a server tool runs, use [approval](./approving-tool-calls.md). A "please confirm" tool isn't
a safe replacement, because the model can forget to call it.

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

const pickDate = clientTool({
  name: 'pick_date',
  description: 'Asks the user to pick a date. Answers with the date.',
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string' } },
    required: ['question'],
  },
  suspensionTimeoutMs: 10 * 60_000,
})

export const notes = defineAgent({
  model: 'claude-sonnet-5-5',
  systemPrompt: 'Take notes. Ask for a date when a reminder needs one.',
  tools: [saveNote, pickDate],
})
```

## Answer it in the browser

In React, use [`pausedToolCall`](./react.md#answer-a-tool-that-waits-for-the-user). With the plain
browser client:

<!-- docs-check setup
import { createConversationClient } from '@rharvey/whorl/browser'
const client = createConversationClient({ baseUrl: '/whorl', conversationId: 'conv_1' })
declare const window: { prompt(message: string): string | null }
-->

```ts
client.subscribe((state) => {
  const paused = state.activeRun?.pausedToolCallId
  const call = state.pendingToolCalls.find((pending) => pending.toolCallId === paused)
  if (paused === undefined || call?.arguments?.kind !== 'inline') return
  const { question } = JSON.parse(call.arguments.data)
  const date = window.prompt(String(question)) ?? 'The user closed the question.'
  void client.answerToolCall(paused, { content: date })
})
```

Everyone who can read the conversation gets the tool's arguments. Set `showArguments: false` if they
shouldn't. The user can also stop the turn with `cancelActiveRun`.

In `whorl-dev`, a form to answer the call is in the inspector, under "waiting on".

## Answer it from a script or a test

<!-- docs-check setup
import { startConversation, type AgentDefinition, type ModelProvider } from '@rharvey/whorl'
declare const notes: AgentDefinition
declare const provider: ModelProvider
-->

```ts
const chat = await startConversation(notes, provider)
const paused = await chat.send('Remind me to water the plants')
if (paused.result.status === 'suspended') {
  const reply = await chat.answer(paused.runId, paused.result.toolCallId, { content: '2027-01-04' })
  console.log(reply.text)
}
await chat.close()
```
