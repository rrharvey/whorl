# 0079. A closed row says what happened

**Status:** accepted. Recorded on 2026-12-27, when the inspector's rows were rewritten. It
keeps the single outline of [record 0049](./0049-the-inspector-is-one-outline.md) and changes
which rows it has and what they say.

## Context

The inspector showed every recorded field, and a developer still could not see at a glance
what a run had done. Rows were named after Whorl's internals, such as "before request" and
"context check". A tool call and a paid call the tool made looked alike. Arguments and results
appeared several times, raw and formatted, in the chat and in the inspector. A status on every row hid
the one that mattered.

## Decision

A closed row says in plain words what happened, and names its kind with a word and a colored
square. A status appears only when it is worth reading. A row exists only if a developer would
know when to open it. Each fact has one home: the chat holds one line per tool call, and the
inspector holds the detail and every total. JSON is laid out to read, one press from the
exact text, and copying always copies the exact text. The body of a request is always exact.
Each part of a
request starts as one line too. Opened rows use plain words, with the recorded field name in the
hover. The Events view keeps the names.

## Consequences

- A developer follows a run without opening anything.
- What a request left out, and a rebuild that does not match, show as warnings on the rows they
  concern.
- Scores and the run-wide hash check have no row. `whorl runs score` and `whorl runs verify`
  print them.
- An older link opens the row that now holds the same thing.

## Options rejected

- **Keep every row and improve the labels.** A better name does not help with a row nobody
  knows when to open.
- **Show payloads only as recorded.** JSON on one long line is slow to read, and changing the
  space between its parts loses nothing when the exact text is one press away.
- **Show tool detail in the chat too.** Two copies compete for the same narrow column, and a
  reader has to check whether they differ.
