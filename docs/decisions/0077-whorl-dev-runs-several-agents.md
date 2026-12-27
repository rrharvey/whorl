# 0077. One whorl-dev runs several agents over one database

**Status:** accepted. Recorded on 2026-12-27.

## Context

A [host](../glossary.md#host) can serve several agents from one `createHttpHost`, but
`whorl-dev` ran one agent. A developer with two agents ran two servers, or edited the config
and restarted. The dev tools also bound no conversation, so after a restart with another
agent, a message could reach the wrong one.

## Decision

The config takes a map of agents, the same map `createHttpHost` takes.

- **One server, one database.** Each entry holds what one agent runs with. The database,
  key, prices and readers are shared.
- **The first message binds the conversation.** The dev tools write the same binding event
  as `createHttpHost`, and refuse a message for another agent before they save it.
- **A run is rebuilt with its own agent.** Replay, resume and the exact request use the agent
  the run names, because two agents can define one [slot](../glossary.md#slot) differently.
- **Older conversations keep their agent where the log names it.** A conversation with no
  binding goes to the agent of its latest run, then to the default.

## Consequences

- Existing configs, databases and logs work unchanged. Nothing is rewritten.
- Renaming an agent leaves its conversations readable, with nobody to answer in them until
  the old name is back.
- A single named agent now binds its new conversations, so another agent cannot answer in
  them later.

## Options rejected

- **A server per agent behind one screen.** Two processes over one database take the
  [writer](../glossary.md#writer) from each other, and separate databases split the list.
- **Changing the agent inside a conversation.** The log says a conversation has one agent, and
  `createHttpHost` would refuse what the dev tools had written.
- **Binding older conversations.** A binding belongs at the start of the log, which is never
  rewritten.
