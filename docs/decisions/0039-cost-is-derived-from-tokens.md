# 0039. Events record tokens, and cost is worked out from a price sheet

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `metrics.md`.

## Context

Whorl reports what each run cost. Prices change, providers correct bills after the
fact, hosts negotiate private rates, and currencies move. Events are permanent and never
edited.

## Decision

Events record token counts and the model's name and version. They never record dollars.
The metrics projection multiplies tokens through a price sheet the host supplies, and it
stamps the sheet's version on every row. With no sheet, every cost reads `unpriced` with
a reason.

## Consequences

- A dollar figure can always be traced to the sheet that produced it.
- Working out an old experiment's cost under a corrected sheet is a re-run over the
  stored tokens.
- A host that wants cost figures has to supply a sheet, which takes about ten lines.

## Options rejected

- **Put dollars in events.** The figure would be wrong the first time a price changed,
  and nobody may fix a stored event.
- **Ship public list prices as the default sheet.** They are wrong for anyone with a
  negotiated rate, and wrong quietly. A dashboard that shows list price to a customer on
  a contract misleads more than one that shows nothing. List prices would also tie
  Whorl's releases to every provider's price changes.
