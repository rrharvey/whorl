# 0081. A host chooses a new conversation's agent by who is calling

**Status:** accepted. Recorded on 2026-12-28, from
[#211](https://github.com/rrharvey/whorl/issues/211).

## Context

A [host](../glossary.md#host) with several agents gave every new conversation that named none to one
`defaultAgent`. An app that wanted another agent for some callers, such as to try a new version on
a few accounts, had to rewrite the request before Whorl saw it. It then worked out the caller twice
and guessed whether the conversation was new.

## Decision

`agentForNewConversation` is an optional function on a host with several agents.

- **It decides for a new conversation whose first message names no agent.** It gets the
  identity the resolver returned, and answers an agent's name or `undefined` for the default.
- **An answer the host doesn't serve is a 500 error,** and nothing is saved.
- **A conversation that has started never moves,** whatever the function answers later.

## Consequences

- The browser sends the same message whichever agent the caller gets.
- A host that leaves the function out works as before.
- The function doesn't control access. A message that names an agent still gets that agent.
- When two first messages arrive together, the one saved first decides the agent.

## Options rejected

- **Rewriting the request in front of the host.** It depends on the shape of the message body, and
  when that changes, callers get the default agent with no error.
- **Falling back to the default on an unknown name.** A typo would send every caller to the wrong
  agent, and nobody would notice.
- **An agent on the identity the resolver returns.** The resolver runs on every request, and the
  choice matters only for the first message.
