# 0029. Messages are stored in Whorl's own shape

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `conversation.md`.

## Context

Each provider has its own message format. Whorl could store messages in one provider's
format and translate for the others, or store its own shape and translate for all of
them.

## Decision

Whorl stores every message in its own shape, as content parts on a node. A renderer for
each provider turns the nodes into that provider's format when Whorl builds a request.
The one exception is reasoning that a provider requires back word for word: the node
keeps that block as the provider wrote it, in a separate `reasoning` field that names
the provider.

## Consequences

- A conversation can switch providers or models part way.
- The log never depends on one vendor's format staying stable.
- Each provider needs a renderer, and the renderer's version is recorded on every step.
- A provider's reasoning block goes back only to that provider. Other providers never
  see it.

## Options rejected

- **Store one provider's format.** It ties every conversation to that provider and blocks
  switching models in the middle of a conversation.
