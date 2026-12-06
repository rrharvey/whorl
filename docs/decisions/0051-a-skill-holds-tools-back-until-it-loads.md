# 0051. A skill holds tools back until it loads, worked out from the conversation

**Status:** accepted. Recorded on 2026-12-06, when skills gained `tools`
([#146](https://github.com/rrharvey/whorl/issues/146)).

## Context

A model offered many tools picks the wrong one more often, and some tools matter only for
the task one skill covers. But every provider puts the tool list ahead of the
conversation, so a step whose list changed reads none of the conversation from the cache.

## Decision

A skill may list agent tools under `tools`. Before each step the run loop offers every
tool no skill names, plus the tools of each skill with a kept load: one of the newest
`skillLimit` successful `load_skill` results, the same ones the policy keeps from
trimming. `stepSettings` sees the offer in `offeredTools` and its own list narrows it. A
name in that list for a held-back tool is left off, not refused. A call to a held-back
tool is denied with a message that names the skills to load. The record's skill catalog
lists each skill's tools.

## Consequences

- A host that sets no `tools` on a skill sees no change in behavior or in its bytes.
- The step after a load that turns tools on pays for a full re-read of the request, and
  so does the step after a load falls past the limit. `docs/skills.md` says when that
  pays.
- The offer comes from the path alone, so `resumeTurn`, a rebuild and the dev tools work
  it out the same way the live step did.

## Options rejected

- **Count every load ever made.** A load past the limit may be trimmed. The model would
  then hold tools whose instructions it can no longer read.
- **Fail the step when its settings name a held-back tool.** A host would have to track
  which skills loaded to write a list at all. A forced call to a held-back tool still
  fails, because the host asked for something the step cannot do.
- **Name the tools in the catalog line.** The model would learn of tools it cannot call
  yet.
