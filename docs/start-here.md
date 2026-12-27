# Run your first agent

<!-- covers: packages/whorl/src/agent/index.ts packages/devtools/src/serve.ts packages/devtools/src/secret-key.ts -->

An agent is a program that sends a conversation to a language model, runs the tools the
model asks for, and repeats until the model has an answer. A tool is a function of yours
that the model can ask for, such as one that looks up the weather or sends an email.

Whorl runs that loop for you. You describe the agent: which model it uses, what its
instructions are, and which tools it has. Whorl does the rest, and it writes down every step
as it goes. So when your agent does something odd, you can look up exactly what the model was
told, what it asked for, and what each call cost.

This page gets an agent running on your machine in about five minutes. It is the first of
five short pages that build on the same agent:

1. **Run your first agent.** This page.
2. [See what it did](./how-a-turn-runs.md): open a chat and look inside.
3. [Give it tools](./add-a-tool.md): let it look things up, and ask before it acts.
4. [Tell it what it needs to know](./context-assembly.md): see what the model reads, and add
   to it.
5. [Stop it halfway](./surviving-a-crash.md): crash it on purpose, and see what survives.

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) 12 or later, and
an Anthropic API key. To use another model provider, see [the OpenAI page](./openai.md) or
[the page for local and other hosted models](./openai.md#ollama-groq-and-other-hosts).

## Create the project

Make a folder and install Whorl in it:

```sh
mkdir trip-helper && cd trip-helper
pnpm init --init-type module
pnpm add @rharvey/whorl @rharvey/whorl-anthropic
pnpm add -D @rharvey/whorl-devtools
```

Then add this file. It is the whole agent:

```ts
// whorl.config.ts
import { createAgent, tool } from '@rharvey/whorl'
import { anthropicProvider, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'

const time = tool({
  name: 'current_time',
  description: 'The current time as an ISO 8601 string.',
  inputSchema: { type: 'object', properties: {} },
  run: () => new Date().toISOString(),
})

export default createAgent({
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
  model: DEFAULT_MODEL,
  systemPrompt: 'You help people plan trips. Keep your answers short.',
  tools: [time],
})
```

The `systemPrompt` holds the agent's instructions. The tool's `description` tells the model
what the tool is for, so the model can decide when to ask for it.

## Run it

Set your API key and start `whorl-dev`, Whorl's development server:

```sh
export ANTHROPIC_API_KEY=your-key
pnpm exec whorl-dev
```

`whorl-dev` finds `whorl.config.ts` in the folder you start it from. Node runs the
TypeScript as it is, so there is nothing to build.

Now chat with your agent:

1. Open the address it prints, `http://127.0.0.1:4319` by default.
2. Under **Tenant**, type any name, such as `me`, and press **Use**. A tenant is one customer
   of your app. Whorl keeps each customer's conversations apart, so it asks whose these are.
3. Under **New conversation**, press **Start**.
4. Send "What time is it in Lisbon?"

The model doesn't know the time, so it asks for your `current_time` tool. Whorl runs the
tool, hands back the result, and the model answers.

## Two things to know now

- **Keep `data/agent.db` and `data/agent.db.secret-key` together.** The first holds your
  conversations. The second is a key Whorl made for that database, and a lost key can't be
  made again. Add `data/` to your `.gitignore`. [Keeping the secret key](./secret-key.md)
  says what the key protects.
- **Talk to the agent only through this web page while `whorl-dev` runs.** Only one program
  at a time can write to a conversation. If a second one starts, it takes over, and the
  first one's next write is refused.

Next: [See what it did](./how-a-turn-runs.md).
