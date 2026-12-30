# Skills

<!-- covers: packages/whorl/src/run/skills.ts packages/whorl/src/agent/skills.ts packages/whorl/src/run/loop.ts packages/whorl/src/http/host.ts packages/devtools/ui/src/components/Composer.tsx -->

Some instructions matter only now and then. A weather agent needs two pages on storm safety when
there is a storm, and on every other day those pages cost money and distract it. A
[skill](./glossary.md#skill) lets the model fetch instructions when it needs them. You can also let
your users call one themselves, the way a slash command works in a chat app.

Use a skill for long instructions that few conversations need. If every conversation needs them, or
they are short, put them in the system prompt, where the model can't miss them.

This page shows how to write a skill, who can call it, what the model sees, and when it pays to keep
tools back.

## How a skill works

You give each skill a name, a one-line description and a function that returns the full text. The
model always sees the names and descriptions. When a task fits one, it calls a tool named
`load_skill`, which Whorl adds for you, and gets the full text. The text stays in view
as the conversation grows, though an old skill may be dropped once several newer ones are loaded.

A skill can also have:

- **Reference files,** which the model reads one at a time with `read_skill_file`.
- **Tools of its own,** which the model is offered only after it loads the skill.

Skills follow the open [Agent Skills](https://agentskills.io/) format. Whorl doesn't read skill
folders itself. Your function can read the text from a file, a database or anywhere else.

## Writing a skill

```js
export const weather = defineAgent({
  name: 'weather',
  model: 'some-model',
  systemPrompt: 'You answer questions about the weather.',
  tools: [getForecast, findShelter],
  skills: [
    {
      name: 'storm-safety',
      description: 'How to advise someone when a forecast carries a severe weather warning.',
      instructions: () => readText('skills/storm-safety.md'),
      files: [
        {
          path: 'wind-thresholds.md',
          description: 'Wind speeds at which common activities become unsafe',
          load: () => readText('skills/wind-thresholds.md'),
        },
      ],
      tools: ['find_shelter'], // offered only once the skill is loaded
    },
  ],
})
```

`readText` stands for your own code. `defineAgent` tells you if a name isn't allowed. Use lowercase
letters, digits and hyphens.

The description decides whether the model loads the skill, so say when to use it, not what is in it.

## Letting a person call a skill

`calledBy` on a skill says who may call it:

- **`'model'`,** the default: the model loads it when a task fits. Your users can't see it.
- **`'person'`:** it loads only when a user calls it, and the model is never told it exists. Use this
  for a task someone should choose to start, such as closing an account.
- **`'both'`:** either can call it.

A person calls one skill with a message, and the message's text becomes the skill's arguments. So
`/fix-issue 123` in a chat box means the skill `fix-issue` with the arguments `123`. The text may be
empty.

<!-- docs-check setup
import { defineAgent, startConversation } from '@rharvey/whorl'
import type { ModelProvider } from '@rharvey/whorl/run'
declare const provider: ModelProvider
const agent = defineAgent({ model: 'any-model', systemPrompt: 'Help with trips.' })
const chat = await startConversation(agent, provider)
-->

```ts
await chat.send('Is Saturday safe?', { skill: 'storm-safety' })
```

### Slash commands in your page

Your page reads the command, and the server never does. Only the page knows whether the user picked
a command or wrote a message that happens to start with a slash, such as `/etc/hosts is empty`.
`parseSkillCall` does the reading for you:

<!-- docs-check setup
import { createConversationClient, parseSkillCall } from '@rharvey/whorl/browser'
declare const typed: string
const client = createConversationClient({ baseUrl: '/whorl', conversationId: 'c1' })
-->

```ts
const skills = await client.listSkills() // [{ name, description, argumentHint? }]

const call = parseSkillCall(typed, skills) // '/storm-safety Is Saturday safe?'
if (call) await client.sendMessage(call.text, { skill: call.skill })
else await client.sendMessage(typed)
```

- **`listSkills` gives you what to show when the user types a slash.** It works before the first
  message, and lists only the skills a person may call. Write their descriptions for your users.
- **`parseSkillCall` returns nothing unless the text starts with `/` and a listed name,** so any
  other message is sent as written.
- **`argumentHint` on a skill,** such as `'[day]'`, tells the user what to type after the name. It
  comes back from `listSkills`.
- **A button works too.** Pass `skill` yourself, with no slash anywhere.

Calling a skill the user may not call fails, and nothing is saved. `useConversation` in React has
the same `listSkills` and `sendMessage`.

The model reads the skill, then the arguments, from its first call on. It counts as loaded like any
other, so its tools are offered and the model doesn't need to load it again. The user's page gets
the skill's name on the message, never its text.

In `whorl-dev`, type `/` in the message box to see the skills.

## What the model sees

This goes at the end of the system prompt, and never changes during a conversation. It leaves out
any skill that only a person can call:

```text
<skills>
You can load a skill with the load_skill tool. Load one before you start a task its description covers.
- storm-safety: How to advise someone when a forecast carries a severe weather warning.
</skills>
```

After it calls `load_skill`, the model gets the text as the tool's result:

```text
<skill name="storm-safety" version="sha256:9f2c41d07ab3">
Lead with the warning and its end time...

Reference files for this skill. Read one with the read_skill_file tool when you need it:
- wind-thresholds.md: Wind speeds at which common activities become unsafe
</skill>
```

When a user calls a skill, the same text comes at the start of their message, and what they typed
follows it:

```text
The user called the skill storm-safety. Follow its instructions.
<skill name="storm-safety" version="sha256:9f2c41d07ab3">
...
</skill>
ARGUMENTS: Is Saturday safe?
```

The arguments stay outside the tag, so the model reads them as the user's words and never as your
instructions. If the skill's text is already in view, a short line points back to it and only the
new arguments are sent.

The model is told to follow what is inside a `<skill>` tag. No other text can pretend to be a skill,
because Whorl escapes that tag everywhere else.

## How long a skill stays

The four newest skills stay when old messages are
[left out to save space](./customizing-the-prompt.md#when-the-request-gets-too-big). Change the
number with `skillLimit`. An older one may be dropped, and the model can load it again. Reference
files are dropped like any other old message. The text of a skill a user called stays with their
message, so the two are kept or dropped together.

If you change a skill's text, a conversation that already loaded it can load the new text. The
version comes from the text, unless you set `version` yourself. Set it if your function returns
something different each time, such as text with the date in it.

## Keeping tools back

A model with many similar tools picks the wrong one more often. Name a tool in a skill's `tools`,
and the model isn't offered it until that skill is loaded. If it asks too early, it is told which
skill to load, or that a user has to call it.

This has a price. Model services keep the start of a request in a cache and charge much less to read
it, and the list of tools comes first of all. So when a skill adds its tools, the next request is
charged almost in full.

- **It pays** when there are many tools, or easily confused ones, and few conversations need them.
- **It doesn't pay** for a few tools with clear names, or for a skill most conversations load. Leave
  `tools` out, and let the instructions say when to use them.

A skill without `tools` changes nothing at the start of the request, so loading it costs only its
own text.

The inspector shows tools that were kept back greyed out, with the skill that adds them. The reasons
are in [record 0052](./decisions/0052-a-skill-holds-tools-back-until-it-loads.md), and
[record 0083](./decisions/0083-a-skill-says-who-may-call-it.md) has those for letting a person call a
skill.

## Open issues

- Read skills from Agent Skills folders ([#81](https://github.com/rrharvey/whorl/issues/81))
