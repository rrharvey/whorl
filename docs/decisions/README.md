# Decision records

This folder holds Whorl's decision records. A decision record is a short page that says
what Whorl decided, why, and which options lost. The other pages in `docs/` describe what
Whorl does today, with at most a sentence of reason beside each rule. The full argument
lives here, so a reader learning how Whorl works does not have to wade through it.

Read a record when you want to know why Whorl works the way it does, or before you
change something a record covers. A record tells you which problem the choice solved, so
you can tell whether a change would bring that problem back.

Records are numbered in the order they were written. A record is never rewritten to match
a new choice. When a decision changes, a new record replaces it, and the old record's
status changes to "superseded by" the new one. The old reasoning stays readable, and the
docs describe only the current choice.

## The format

Each record stays under about 350 words and has these parts:

- **Title:** the decision, stated as what Whorl does.
- **Status:** accepted, or superseded by a later record. The line also says when and
  where the record came from.
- **Context:** the problem, in plain words.
- **Decision:** what Whorl does.
- **Consequences:** what follows, good and bad.
- **Options rejected:** each option with the reason it lost. A record lists only options
  that were actually weighed.

To add a record, copy the newest one, take the next number, and add a line to the index
below. Link the record from the page that describes the behavior.

## Index

| Record                                                       | Decision                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| [0001](./0001-one-log-every-record-is-a-view.md)             | One log, and every other record is a view built from it       |
| [0002](./0002-one-writer-per-stream.md)                      | One writer per stream, enforced by the storage driver         |
| [0003](./0003-streamed-text-stays-out-of-the-log.md)         | Streamed text goes to clients only, never to the log          |
| [0004](./0004-redact-on-the-way-out.md)                      | The log keeps everything, and readers strip what they pass on |
| [0005](./0005-audit-scope-is-a-filter.md)                    | Audit scope is a versioned filter over the log                |
| [0006](./0006-record-intent-before-an-effect.md)             | Record the intent on disk before a tool's outside effect      |
| [0007](./0007-blobs-live-and-die-with-their-conversation.md) | Blobs are removed only with their conversation                |
| [0008](./0008-resume-from-a-position-per-stream.md)          | A client resumes from one position per stream                 |
