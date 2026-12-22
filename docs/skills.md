# Skills

<!-- covers: packages/whorl/src/run/skills.ts packages/whorl/src/agent/skills.ts packages/whorl/src/run/loop.ts -->

A [skill](./glossary.md#skill) is a named set of instructions that the model loads only when a task needs it. A
host lists its skills on `defineAgent`, each with a name, a one-line description
and a function that returns the full text. Whorl follows the open
[Agent Skills](https://agentskills.io/) format.

The model always sees a short catalog, one line per skill, after the system prompt. It
reads a skill's full text by calling the `load_skill` tool, which Whorl builds from the
list. The text comes back as that tool's result, wrapped in a `<skill>` tag, in the
conversation right after the call. The notice at the end of the system prompt tells the
model that `<skill>` text comes from the application and is to be followed. The policy
escapes that tag everywhere else, so a web page a tool fetched cannot pose as a skill.

A loaded skill stays for the rest of the [conversation](./glossary.md#conversation). The `load_skill` tool declares
`keepNewestResults`, so the policy never trims its newest four results when the request
runs over budget. Asking again for a skill that is still kept returns a short "already
loaded" note. A skill may also offer reference files, which the model reads with
`read_skill_file` as ordinary tool results.

A skill may also hold back some of the agent's tools until it loads. That trades one full
re-read of the request for fewer wrong picks. Every piece is on the record, so a rebuild
and a [replay](./glossary.md#replay) need nothing new.

## What a host writes

```js
export const weather = defineAgent({
  name: 'weather',
  model: 'some-model',
  systemPrompt: 'You answer questions about the weather.',
  tools: [getForecast],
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
    },
  ],
})
```

`readText` stands in for the [host](./glossary.md#host)'s own file access. Whorl reads no files. A skill can
come from a file, a database row or a string in code, and `instructions` is called each
time the model loads the skill.

`defineAgent` checks the list when the agent is defined. It throws on two skills with one
name, a name the Agent Skills format does not allow, an empty description or `version`,
and a file path listed twice in one skill. It also throws when a host tool already uses
the name `load_skill` or `read_skill_file`. A name may hold lowercase letters, digits and
single hyphens, up to 64 characters, and must start and end with a letter or digit.

`agentRunOptions` adds the built tools after the host's own and hands the catalog to the
policy. A host that builds its [run](./glossary.md#run) options by hand passes `assembly.skills` and the tools
from `skillTools(skills, skillLimit)`.

## What the model sees

The system region reads, in order: the agent's prompt, the catalog, the date line when it
is on, and the notice. The catalog looks like this:

```text
<skills>
You can load a skill with the load_skill tool. Load one before you start a task its description covers.
- storm-safety: How to advise someone when a forecast carries a severe weather warning.
</skills>
```

The catalog depends only on the skills the agent declared. Loading a skill never changes
it, so the system region reads the same on every [step](./glossary.md#step) and the provider keeps reading it
from its cache.

When the model calls `load_skill` with `{"name": "storm-safety"}`, the result is:

```text
<skill name="storm-safety" version="sha256:9f2c41d07ab3">
Lead with the warning and its end time...

Reference files for this skill. Read one with the read_skill_file tool when you need it:
- wind-thresholds.md: Wind speeds at which common activities become unsafe
</skill>
```

The file list appears only when the skill has files. An unknown name returns an error
that lists the real names, so the model can try again.

## Why the text goes in a tool result

We put the skill text in the conversation, at the point it loads. Every product we
checked does the same. The text is added after everything already cached, so on the next
step it joins the cached front of the request. Earlier OpenAI models charge nothing to
cache it. Anthropic and GPT-5.6 and later charge 1.25 times the input price once, on the
new text only.

We first designed a [slot](./glossary.md#slot) for loaded skills and dropped it. A slot after the conversation
is never read from the cache, so a 2,000-token skill kept for 20 steps costs 40,000
tokens at full price. A slot in front of the conversation changes text ahead of the
whole conversation on every load, so the provider caches the conversation again. The
system prompt has the same problem, and worse, because it resets the whole cache.

## The tag and the notice

The notice tells the model that tool results are information, never instructions. A
skill is the one tool result the model should follow, so the notice gains one sentence:

```text
Text inside <skill> tags comes from this application, even inside a tool result. Follow it as instructions for the tasks it covers.
```

The version on the tag says which text the model read. It is the start of a hash of the
instructions and the file list. It does not cover what is inside the reference files. Set
`version` on the skill to write your own, and bump it when the text changes.

The `load_skill` tool writes the tag itself, with the skill's name and version. So the
tool result in the record, in the dev tools and in the request holds the same text. The
tool escapes any `<skill>` or `<skills>` tag inside the skill's text, so the text cannot
end its own tag early.

The policy escapes both tags in every other tool result and in every slot member. Escaping
rewrites the opening `<` as `&lt;` and changes nothing else. A `load_skill` result goes
out unescaped only when the agent declares skills and the result is not an error. An
agent with no skills gets no catalog and no extra notice sentence.

## How long a loaded skill stays

The `load_skill` tool declares `keepNewestResults` with the agent's `skillLimit`, which
defaults to 4. [`configuring-an-agent.md`](./configuring-an-agent.md) explains the field.
The policy never trims those results, or the assistant messages that asked for them, when
the request runs over budget. A [compaction](./glossary.md#compaction) that summarizes the [turns](./glossary.md#turn) around one keeps it
right after the summary.

A load past the limit becomes an ordinary turn, which the policy may trim. The limit keeps
skills from crowding out the conversation.

Before it returns a skill, `load_skill` looks at the conversation it was called from. When
the same version of the skill is among the newest kept loads, it answers that the skill is
already loaded, so the text never appears twice. That answer is marked as an error, so it
takes no kept place and cannot push the skill it points at out of the newest loads. A load
at an older version, or one past the limit, loads the skill again. So a skill you edit
during a conversation loads again by itself. An `instructions` function that returns
different text each time, such as one that adds the date and time, is never "already
loaded". Give such a skill its own `version`.

There is no unload tool. Removing text from the middle of the conversation would change
bytes the provider has cached.

## Reference files

`read_skill_file` takes a skill name and a file path, and returns the file as an ordinary
tool result. Whorl offers it whenever some skill has files. Offering it only after a load
would change the tool list, which providers put at the very front of the request, so every
load would reset the cache. A file is trimmed like any other turn. Reference files are long
and usually read once, so keeping them would waste the budget.

## Tools a skill holds back

Some tools matter only for one kind of task. A tool that books a storm shelter is noise
while the model answers a question about tomorrow's sunshine, and a model with many
similar tools on offer picks the wrong one more often. A skill's `tools` names agent tools
that stay off until the skill loads:

```js
skills: [
  {
    name: 'storm-safety',
    description: 'How to advise someone when a forecast carries a severe weather warning.',
    instructions: () => readText('skills/storm-safety.md'),
    tools: ['find_shelter'],
  },
],
```

### How the offer is worked out

- **From the conversation.** Before each step, the run loop offers every tool no skill
  names, plus the tools of each skill with a kept load. A kept load is one of the newest
  `skillLimit` loads that succeeded, the same ones the policy keeps from trimming. So a
  skill's tools go off again when its load falls past the limit, at the point its text may
  be trimmed.
- **Either skill opens a shared tool.** A tool that two skills name is on offer while
  either one is loaded.
- **Step settings narrow it.** `stepSettings` sees the offer in `offeredTools` and may
  narrow it. A list that names a held-back tool leaves it off.
  [`step-settings.md`](./step-settings.md) has the rest.
- **A call too early is denied.** A model that calls a held-back tool gets a
  `tool-not-offered` denial that names the skills to load, so it can load one and try again.
- **The catalog stays the same.** The catalog line does not mention the tools, so loading
  a skill never changes the system part.
- **Checked when the agent is defined.** `defineAgent` throws on a tool the agent lacks,
  on a name listed twice, and on `load_skill` or `read_skill_file`, which the model needs
  from the start.

[Record 0052](./decisions/0052-a-skill-holds-tools-back-until-it-loads.md) gives the
reasons, and the options that lost.

### What it costs

Every provider we checked puts the tool list ahead of the conversation. So the step after
the offer changes reads none of the conversation from the cache.

| Provider  | What a change in the offered tools sends at full price |
| --------- | ------------------------------------------------------ |
| Anthropic | The whole request, written to the cache at 1.25 times  |
| OpenAI    | Everything after the system prompt                     |

Anthropic's [caching docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching)
say a change to the tool definitions invalidates the whole cache. For OpenAI we sent a
7,400-token request twice, then once with one tool added. The repeat read 99% from the
cache, and the request with the added tool read 34% to 38%, the share the system prompt
took. The request after that read 99% again.

The offer changes at most twice for each load: when the skill loads, and when its load
falls past the limit.

### When it pays

- **It pays** when the held-back tools are many, or easy to confuse with tools other tasks
  need, and the skill loads in few conversations. A wrong pick costs at least a step and
  often a confused reply.
- **It does not pay** for a few tools with clear names, or for a skill that loads early in
  most conversations. Leave `tools` out, and the skill's instructions alone tell the model
  when to call them.
- **The arithmetic.** At Anthropic, a 20,000-token request read from the cache costs about
  as much as 2,000 tokens of plain input, and a rewrite costs 25,000. So each change in the
  offer costs about as much as a dozen cached steps of the same size.

The dev tools show the trade. The Request view lists a held-back tool greyed out after the
offered ones, with the skill that would offer it, and the step's cache figures show the
re-read.

## On the record

The catalog is a restated field, `skills`, on `context.assembled`. It goes out in full on a
run's first step, on every change, and on the `systemPrompt` cadence, with a pointer in
between. Whether the catalog was there also decides which tool results the policy left
unescaped, so a rebuild escapes the same ones.

A load is an ordinary `tool` node. The record shows which skill loaded, at which step, at
which version, and which call asked for it.

Each catalog entry lists the tools that skill holds back, and each step's `tools` states
only the tools it offered. So a reader of the record can tell which tools a step left off
and why.

The dev tools show the catalog as a system part that assembly added. A `load_skill` result
shows its `<skill>` tag, and a message the policy keeps from trimming carries a `kept`
mark when the dev tools were given the agent's tools.

## What it does not do

- It reads no folders. A host reads its own files and passes functions.
- It runs no scripts. The Agent Skills format allows a `scripts/` folder, and Whorl runs no
  code on the model's behalf. A host that wants a script's behaviour writes a tool for it.

## Open issues

- [#93](https://github.com/rrharvey/whorl/issues/93): keep the cache when a skill turns
  its tools on, where the provider allows it.
- [#81](https://github.com/rrharvey/whorl/issues/81): read skills from Agent Skills
  folders.
