# Whorl documentation

New to Whorl? Follow these five short pages in order. Together they build one agent on your
machine, a step at a time.

1. [Run your first agent](./start-here.md)
2. [See what it did](./how-a-turn-runs.md)
3. [Give it tools](./add-a-tool.md)
4. [Tell it what it needs to know](./context-assembly.md)
5. [Stop it halfway](./surviving-a-crash.md), and see what survives a crash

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
- [Let a tool's result be the answer](./ending-a-turn-from-a-tool.md)
- [Record what a tool spends](./host-records.md)

**Choose a model**

- [Use OpenAI](./openai.md)
- [Use a local model, Groq, OpenRouter and others](./openai-compatible-hosts.md)

**Look inside and test**

- [Use the dev tools](./devtools.md), and [read the inspector](./devtools-inspector.md)
- [Read a turn's full time and cost](./run-report.md)
- [Test your agent without a model](./testing.md)
- [Try a change on recorded conversations](./evals.md)

## Production

**Serve your agent**

- [Host it over HTTP](./hosting.md)
- [Build a chat page in React](./react.md)
- [Control who sees which conversation](./access-control.md)
- [Serve several agents](./serving-several-agents.md)

**Store and protect data**

- [Use Postgres](./postgres.md)
- [Run on several machines](./running-on-several-machines.md)
- [Recover after a crash](./crash-recovery.md)
- [Keep the secret key safe](./secret-key.md)
- [Delete a conversation](./deleting-a-conversation.md)
- [Know what Whorl records and what you must](./what-whorl-records.md)

**Watch it run**

- [Track tokens and cost](./metrics.md)
- [Find out what went wrong](./diagnostics.md)
- [Send traces to your tracing service](./opentelemetry.md)

## Reference

- [Agent settings](./configuring-an-agent.md): every field, and how each kind of host runs an
  agent
- [API](./reference/api/README.md): every exported type and function
- [Event types](./event-types.md) and [the fields every event has](./events-reference.md)
- [Content parts](./content-parts.md): how text, files and secrets are stored
- [The context record](./context-record.md): what the log says about each request
- [Client protocol](./client-protocol.md) and [its version number](./protocol-version.md): for a
  client in any language
- [Glossary](./glossary.md): every Whorl word

## Inside Whorl

You don't need these to use Whorl. They are for changing it, or for connecting something new to
it.

- [The event log](./event-log.md): start here
- [Conversations and slots](./conversation.md)
- [A turn in detail](./turn-in-detail.md)
- [The default assembly policy](./default-assembly-policy.md)
- [Caching the front of the request](./provider-caching.md)
- [How slot content is marked](./slot-content-trust.md)
- [Streaming and interruption](./streaming-and-interruption.md)
- [Storage](./storage.md), and [finding and watching streams](./storage-queries.md)
- [Checkpoints and rebuilds](./checkpoints-and-rebuilds.md)
- [Connect a new model API](./writing-a-provider.md)
- [Why Whorl works this way](./decisions/README.md): one short record per decision
- [How to write these docs](./writing.md)
