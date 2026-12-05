# 0042. The host decides retention and summaries for metrics

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `metrics.md`.

## Context

The metrics projection writes one row per source event. Over time those rows grow, and
most deployments want to keep them for a while and then summarize or drop them.

## Decision

Whorl ships no retention window and no summary tables. Each row carries its source
event's id, a timestamp and the correlation ids, so grouping by any window is a query.
Anything a host builds on top reads rows, never events.

## Consequences

- The projection stays one row per event, keyed on that event, so reprocessing
  overwrites rows and never double counts.
- Each host chooses how long rows live and what a summary keeps, based on its own
  dashboards, finance needs and any rules it must follow.

## Options rejected

- **Ship a default retention window and summaries.** How coarse a summary is and what it
  drops depend on the deployment. A shipped default would be wrong for most hosts, and
  nobody would notice until they needed the detail it dropped. A field added to a summary
  later has nothing to fill it from.
- **Have the projection write summaries itself.** It would need to hold a running total
  across restarts, and the fold would stop being one row per event.
