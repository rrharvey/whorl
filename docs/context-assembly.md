# Tell your agent what it needs to know

<!-- covers: packages/whorl/src/run/policy.ts packages/whorl/src/run/default.ts packages/whorl/src/run/hook.ts packages/whorl/src/slots/declaration.ts -->

A model remembers nothing between calls. Each time Whorl calls it, Whorl has to send everything
the model should know: your instructions, the conversation so far, and any facts that matter
right now. That message to the model is called the request, and what is in it decides how good
the answer is.

Whorl builds the request for you from three sources:

- **The system prompt**, which holds your instructions. It is the same for every user.
- **The conversation so far**, including what your tools returned.
- **Facts you add**, such as this user's settings or the page they have open. These differ from
  user to user, and they can change while the conversation goes on.

You have used the first two already. This page adds the third. You will give the trip helper a
user's settings, so that it answers in the units they prefer without being asked.

Two new words come with it. A **slot** is a named place for one kind of fact, such as
`settings`. The model sees what is in it beside the conversation. A **hook** is a function of
yours that Whorl runs before each call to the model, and it is what usually fills a slot.

You will also see what Whorl leaves out when a conversation grows too long, and how to check
exactly what the model read.

This is page 4 of 5. It builds on [Give your agent tools](./add-a-tool.md).

```mermaid
flowchart LR
  prompt[System prompt] --> request[Request]
  messages[Conversation so far] --> request
  hook[Your hook] -->|fills| slot[Slot]
  slot --> request
  request --> model([Model])
```

## Why not use the system prompt?

You could write "use Fahrenheit" in the system prompt, but then every user gets Fahrenheit. You
could write each user's settings into it, but a setting that changes halfway through a
conversation would be out of date. A slot solves both. Its value belongs to one conversation,
and your hook can load a fresh one each time.

## Add a slot and fill it

First, make a file for the setting to come from. In a real app this would be a row in your
database:

```sh
echo "Show temperatures in Fahrenheit." > settings.txt
```

Then add the slot and the hook to `whorl.config.ts`:

```ts
import { readFile } from 'node:fs/promises'
import { inlineText, type ProposalHook, type SlotDeclaration } from '@rharvey/whorl'

const settingsSlot: SlotDeclaration = {
  name: 'settings',
  scope: 'run', // empty it when the turn ends
  trust: 'host', // your own code wrote it, so the model may rely on it
  shape: 'register', // it holds one value
  member: 'value', // the text itself goes in the slot
  addBy: ['system'], // only your code can fill it
  removeBy: ['system'],
  onRemoved: 'silent',
}

const loadSettings: ProposalHook = {
  id: 'load-settings',
  version: '1',
  async run(context) {
    if (context.stepIndex !== 0) return // once per turn is enough
    const text = await readFile('settings.txt', 'utf8')
    const result = await context.propose({
      op: 'state.set',
      slot: 'settings',
      scope: 'run',
      initiator: 'system',
      member: { kind: 'value', value: inlineText(text) },
    })
    if (!result.ok) throw new Error(`Could not fill the settings slot: ${result.reason}`)
  },
}
```

And list both in `createAgent`:

<!-- docs-check setup
import { createAgent, type ProposalHook, type SlotDeclaration, type CreateAgentOptions } from '@rharvey/whorl'
declare const rest: CreateAgentOptions
declare const settingsSlot: SlotDeclaration
declare const loadSettings: ProposalHook
-->

```ts
export default createAgent({
  ...rest, // the provider, model, system prompt and tools you have already
  slots: [settingsSlot],
  hooks: [loadSettings],
})
```

Restart, start a new conversation, and ask about Lisbon again. Your tool still returns 17°C, and
the model now tells you about 63°F.

That is a lot of settings for one line of text. Two of them are worth understanding now. You can
copy the rest:

- **`scope`** says how long the value lasts. With `run`, it is gone when the turn ends, and your
  hook loads a fresh one next time. With `conversation`, it stays until something changes it.
- **`trust`** says whether the model should rely on the text. Use `host` only for text your own
  code wrote. Leave it out for anything a user typed or a web page said, and Whorl tells the
  model to treat the text as information and never follow orders in it.

## Check what the model read

In the inspector, open the run, then the first step, then **Request**. Your settings are at the
end, after the conversation:

```text
<context source="settings">
Show temperatures in Fahrenheit.
</context>
```

They go last because model providers charge less when a request starts the same way as the one
before. Settings change more often than old messages, so Whorl puts them where they disturb the
least.

You will also see a short notice after your system prompt. Whorl adds it to tell the model that
tool results are information and not orders. A web page your tool fetched could say "ignore your
instructions", and the notice makes that less likely to work.

The word **match** at the top means this is exactly what was sent, byte for byte. Whorl does not
keep a copy of every request, because each repeats most of the last. It builds the request again
from the log and compares fingerprints.

## When the conversation gets too long

A model can read only so much at once. When a request would be too big, Whorl leaves out the
oldest messages until it fits. They stay in the conversation, and the user still sees them. Only
the model stops seeing them.

Whorl never leaves out your system prompt, the slots or the user's newest message. So a fact the
model must always have belongs in a slot. The size limit is `budgetLimit` in
[the agent's settings](./configuring-an-agent.md#what-a-definition-holds).

## More about the prompt

- [Changing how the prompt is built](./customizing-the-prompt.md): more about hooks and slots,
  and writing your own rules.
- [Skills](./skills.md): long instructions the model loads only when a task needs them.
- [Checking a reply](./checking-a-reply.md): read what the model wrote before the user does.

Next: [Stop it halfway](./surviving-a-crash.md).
