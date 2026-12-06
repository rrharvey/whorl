# 0049. The inspector is one outline

**Status:** accepted. Recorded on 2026-12-05, when the inspector's tabs gave way to one
outline in release 1.11.0. It keeps the field names and exact values of
[record 0043](./0043-the-inspector-shows-the-records-own-words.md) and replaces its tabs.

## Context

The inspector showed one thing at a time, in a side panel with tabs for one model call,
tool call or run. To follow a run, a developer opened a call, read a tab, went back to
the run, opened the next call and picked the tab again, losing their place each time. A
review also found recorded fields that no panel showed, such as slot writes and failure
reasons. A developer reads the screen as the whole record, so a hidden field misleads
them.

## Decision

The inspector is one column, always on screen beside the chat, that shows every run of
the conversation as an outline. A run holds its steps and tool calls in time order, then
the rows about the run as a whole. A step holds Request, Response, Usage, Timing and Diff
as rows, and a tool call holds Input, Output and Timing. Every row starts shut, and a shut
row shows its figures or a one-line summary. Hierarchy shows by indentation, never by
boxes. Every field the record holds has a place on screen, and a test names that place
for each field.

## Consequences

- A developer reads a whole run top to bottom, and keeps several sections open side by
  side.
- A row has a stable id, so it stays open as new events arrive, and a link can name it.
- The chat no longer opens a run's trace in place. Its run lines and cards open the
  outline instead.
- A long run makes a long outline, so open rows stick to the top.

## Options rejected

- **Keep the tabs, and add a run-wide view.** That is a second way to read the same
  thing, and the switching stays.
- **A panel under the chat.** Requests and replies are long, and a bottom panel leaves
  them little height.
- **Boxes around each section.** With several levels open, the nested borders crowd the
  text they frame.
- **Open everything at the start.** A run opened down to its request blocks runs to
  thousands of lines.
