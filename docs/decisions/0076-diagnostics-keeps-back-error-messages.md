# 0076. Diagnostics keeps back an error's message unless the host asks for it

**Status:** accepted. Recorded on 2026-12-22, for
[#163](https://github.com/rrharvey/whorl/issues/163). It narrows
[0020](./0020-diagnostics-sends-shape-never-content.md), which stays in force for content
parts.

## Context

Diagnostics promises never to send content. A trace record for a failure copied the
event's `message`, on the belief that Whorl writes every such message itself. It does not.
When a reply should be JSON and is not, the message holds the parser's error, which quotes
the start of the reply. A tool's error text is whatever the tool wrote. So a few words of a
conversation could reach another company's service.

## Decision

A trace record carries a failure's `code` and leaves its `message` out. The reader takes
`revealErrorMessages`, false by default, which sends the message too. The OpenTelemetry
reader already has a setting with the same name and default.

## Consequences

- A host that showed `failure.message` sees only the code until it sets the option.
- An alert keyed on the code keeps working, and the message is still in the log.
- 0020 rejected a setting that reveals content. This one is narrower. It never sends a
  content part, but an error can quote as much as its author wrote into it, so it stays off
  until a host turns it on.

## Options rejected

- **Clean the messages where they are written.** Whorl could stop quoting the parser, but it
  cannot clean what a tool throws. The dev tools would also lose a useful error.
- **No setting at all.** A host that writes diagnostics to a file on its own machine has good
  reason to want the message.
