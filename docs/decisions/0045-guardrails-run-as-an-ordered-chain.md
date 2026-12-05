# 0045. Several guardrails run as an ordered chain, and a replace ends it

**Status:** accepted. Recorded on 2026-12-05, when a run gained a list of guardrails.

## Context

A guardrail is host code that checks a step's text before the client sees it. A run took
one. A host with two concerns, such as phone numbers and links, had to fold both into one
check, which gave the log one `id` and one version for two sets of rules. A check that is
built to retry or to replace the reply also needs to know what the other checks did.

## Decision

A run takes `guardrails`, a list, and asks the checks in the list's order. Each check
judges the text the one before it let through. An allow passes the text on unchanged.
An edit passes the edited text on. A replace ends the chain, and so does a throw. Each
check that ran writes its own `guardrail.evaluated`. On a replace, an edit or an error,
its `withheld` is the text that check was handed. An allow passes that text on unchanged.
Two checks in one list may not share an `id`.

The single `guardrail` field stays, read as a list of one. Setting both is an error.

## Consequences

- Each rule set has its own `id` and version on the record.
- A later check judges what would actually be sent, so it never passes text an earlier
  check removed.
- The log reads back link by link, from the model's text to the stored message.
- The host chooses the order, and the order matters. A check that may replace the whole
  reply belongs first.

## Options rejected

- **Ask every check on the model's own text and merge the verdicts.** Two edits to one
  text have no safe merge, and a later check could approve text an earlier one removed.
- **Let a replace pass its text on to the next check.** The host wrote that text, so
  judging it again only adds cost and a second place to disagree.
- **Replace `guardrail` with `guardrails` outright.** The packages are past 1.0, and
  every host that sets one check would break for no gain.
