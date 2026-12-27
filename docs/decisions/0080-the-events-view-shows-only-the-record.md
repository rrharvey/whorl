# 0080. The Events view shows only the record

**Status:** accepted. Recorded on 2026-12-27, when the Events view was rebuilt after the
inspector ([record 0079](./0079-a-closed-row-says-what-happened.md)).

## Context

The inspector answers what a run did, what it cost and how long it took. The Events view also
answered those questions, in its own way. Its panel for one event added up tokens, time and
unfinished calls as of that event. Those sums competed with the inspector's totals and pushed the
record down the panel. The list had less than half the window, so a row's words were cut after about
ten letters. A run began at a small symbol. Filters dimmed other rows and left them in the way.

## Decision

The Events view has one job: show exactly what was recorded, in order. Everything on it is the
record itself or helps a developer read it.

- The list has most of the window. A row keeps the recorded event name and says beside it what
  happened. Runs and steps have headings in words, and each row has its time since the run began.
- A filter hides every other row.
- The panel holds the payload once. What a field means, and the message an id stands for, are in
  the hover on its name. The fields every event carries stay closed below it.
- Sums live in the inspector alone.

## Consequences

- A developer can read a run's events from top to bottom without opening one.
- No screen shows totals as of one event. The inspector has them for a call, a run and the
  conversation, and the list shows what was still open at any point.
- A link saved with the older filters still works. Their names in the address are the same.

## Options rejected

- **Remove the view.** It is the one place that shows events in the order they were written, which
  is what a developer needs when the inspector's story looks wrong.
- **Fold it into the inspector.** The inspector groups events by call and by tool, so their order
  across the whole conversation is lost.
- **Use plain words in place of event names.** A developer searches the code and the log for the
  recorded name.
