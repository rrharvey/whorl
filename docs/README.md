# Whorl documentation

New to Whorl? Follow these five short pages in order. Together they build one agent on your
machine, a step at a time.

1. [Run your first agent](./start-here.md)
2. [See what it did](./how-a-turn-runs.md)
3. [Give it tools](./add-a-tool.md)
4. [Tell it what it needs to know](./context-assembly.md)
5. [Stop it halfway](./surviving-a-crash.md), and see what survives a crash

Already have an app? [Watch it in the dev tools](./devtools-beside-your-app.md): use your app, and
see every model call and tool call appear beside it as it happens.

After that, come back when you need something:

- [**Guides**](#guides): do one thing, such as adding a skill or testing your agent.
- [**Production**](#production): run your agent for real users.
- [**Reference**](#reference): look up an exact name, field or word.
- [**Inside Whorl**](#inside-whorl): learn how Whorl is built.

## Guides

**Shape what the agent does**

- [Change how the prompt is built](./customizing-the-prompt.md)
- [Load long instructions only when needed](./skills.md), with skills
- [Check a reply before the user sees it](./checking-a-reply.md), with guardrails
- [Use different settings for some steps](./step-settings.md), such as another model
- [Get replies as JSON](./structured-replies.md)
- [Send images and files](./images-and-files.md)

**Do more with tools**

- [Ask a person before a tool runs](./approving-tool-calls.md)
- [Run a tool in the user's browser](./client-side-tools.md)
- [Use tools from an MCP server](./mcp-tools.md)
- [Run several tool calls at the same time](./running-tools-at-once.md)
- [Show the user what your agent is doing](./react.md#show-what-your-agent-is-doing)
- [Let a tool's result be the answer](./ending-a-turn-from-a-tool.md)
- [Record what a tool spends](./host-records.md)

**Choose a model**

- [Use OpenAI, a local model, Groq, OpenRouter and others](./openai.md)

**Look inside and test**

- [Watch your app in the dev tools](./devtools-beside-your-app.md) while you use it
- [Use the dev tools](./devtools.md), and [read the inspector](./devtools-inspector.md)
- [Test your agent without a model](./testing.md)
- [Try a change on recorded conversations](./evals.md)

## Production

**Serve your agent**

- [Put it on a server](./hosting.md)
- [Build a chat page in React](./react.md)
- [Control who sees which conversation](./access-control.md)
- [Serve several agents](./serving-several-agents.md)

**Store and protect data**

- [Choose a database, and grow past one server](./storage.md)
- [Use Postgres](./postgres.md)
- [Recover after a crash](./crash-recovery.md)
- [Keep secrets out of the log](./secret-key.md)
- [Delete a conversation](./deleting-a-conversation.md)

**Watch it run**

- [Track tokens and cost](./metrics.md)
- [Find out what went wrong](./diagnostics.md)
- [Send traces to your tracing service](./opentelemetry.md)

## Reference

- [Agent settings](./configuring-an-agent.md): every setting and its default
- [API](./reference/api/README.md): every exported type and function
- [Event types](./event-types.md): every kind of entry in the log
- [The context record](./context-record.md): what the log says about each request
- [Client protocol](./client-protocol.md): for a client in any language
- [Glossary](./glossary.md): every Whorl word

## Inside Whorl

You don't need these to use Whorl. They are for changing it, or for connecting something new to
it.

- [The event log](./event-log.md): start here
- [Conversations and slots](./conversation.md)
- [Connect a new model API](./writing-a-provider.md)
- [Why Whorl works this way](./decisions/README.md): one short record per decision
- [How to write these docs](./writing.md)
