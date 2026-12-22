# 0075. A browser sees the arguments a person has to answer for

**Status:** accepted. Recorded on 2026-12-22, for
[#156](https://github.com/rrharvey/whorl/issues/156).

## Context

The HTTP host withheld every tool argument from the browser. That suits most tools, whose
arguments can hold internal ids or text the user never typed. It broke the two features
that put a question to a person. Someone asked to approve `delete_note` could not see
which note, and a page that runs a `confirm` tool never received the question.

## Decision

- A tool may set `showArguments`. Left out, a client-side tool and a tool with
  `needsApproval` show their arguments, and every other tool hides them.
- The person sees the arguments on the log, which are the ones the tool runs with.
- The setting is read when an event goes out and is never written to the log. A log is
  permanent, and who may see a call can change
  ([0038](./0038-untagged-content-is-sensitive.md)). A change covers old conversations.
- The host looks the tool up by name in the conversation's own agent. A tool the agent no
  longer has shows nothing.
- Results, arguments still being written, and arguments also tagged `internal` or `secret`
  stay hidden.

## Consequences

- `needsApproval: true` is enough to build an approval page.
- Upgrading shows arguments that 0.3 hid. `showArguments: false` hides them again.
- Everyone who may read the conversation sees them, and not only the person who answers.
- When `needsApproval` is a function, the calls it lets through show their arguments too,
  because they reach the browser before the function runs.
- Each stream connection reads the conversation's first event, to learn its agent.

## Options rejected

- **Hide by default, and let each tool opt in.** A forgotten setting would leave a person
  approving blind, and nothing would warn the author.
- **Reveal by tag on the host.** Arguments and results share the tag `tool-io` across every
  tool, so opening one tool would open them all.
- **A list of tool names on the host.** It sits away from the tool, so renaming the tool
  would hide its arguments again without a word.
- **A sentence the tool writes for the person.** They would approve the sentence and not
  the call. It could be added later, beside the arguments.
