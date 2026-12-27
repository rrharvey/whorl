# Letting a tool's result be the answer

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/tools/** -->

After a tool runs, Whorl always calls the model again so it can write the answer. Sometimes you
already know what the answer should be. When a notes app's search finds nothing, "I couldn't find
any notes about that" is all there is to say. Another model call would cost money, take a few
seconds, and might still say something wrong.

So a tool can end the turn itself, with text you wrote. Use this only when the text needs no
judgment. If the answer should depend on what else the user said, let the model write it.

## Return the answer

The tool returns `endTurn` with the text for the user, beside the usual `content`:

<!-- docs-check setup
import { tool } from '@rharvey/whorl'
declare const notes: { search(words: string): Promise<string[]> }
-->

```ts
const searchNotes = tool({
  name: 'search_notes',
  description: "Searches the user's notes.",
  inputSchema: { type: 'object', properties: { words: { type: 'string' } }, required: ['words'] },
  run: async ({ words }) => {
    const found = await notes.search(String(words))
    if (found.length > 0) return found.join('\n')
    return {
      content: 'No notes matched.', // what the model reads on later turns
      endTurn: { text: "I couldn't find any notes about that." }, // what the user reads
    }
  },
})
```

The tool decides each time it runs, so the same tool can end the turn when it finds nothing and let
the model answer when it finds something.

## What to expect

- **The other tools still run.** If the model asked for several tools in one step, all of them
  finish first. If more than one returns `endTurn`, the first in the order the model asked is used.
- **An error result can end the turn too.** A tool that throws can't.
- **The user's app needs no change.** The answer arrives as an ordinary message, all at once.
- **You can tell who wrote it.** The message names the tool call in `fromToolCall`, and the run's
  `run.completed` event names it in `endedBy`.
- **[Reply schemas](./structured-replies.md) don't apply,** because the model wrote nothing.

## Checking an ending

[Guardrails](./checking-a-reply.md) skip this text, because your own code wrote it. If your tool
passes on words from somewhere else, such as a web page, set `checksEndTurn: true` on the guardrail
so they are checked. If the check refuses the text, the model writes the answer after all.
