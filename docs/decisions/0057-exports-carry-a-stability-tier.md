# 0057. Exports carry a stability tier

**Status:** accepted. Recorded on 2026-12-20, when the tiers were added.

## Context

Whorl exported 1,126 names across 25 entries, with no word on which of them a host could
rely on. A host reading the API reference could not tell `runTurn` from a helper that one
part exported for another part's use. Any rename was then a possible break for someone,
so either Whorl could not change its own insides or hosts could not trust a minor release.

## Decision

Every export carries one TSDoc tag: `@stable`, `@advanced` or `@internal`.

- **Stable** exports stay in each part's entry, and keep their shape until the next major
  release.
- **Advanced** exports move to a sibling entry whose name ends in `/advanced`. They may
  change in a minor release. The import path itself shows the choice in review.
- **Internal** exports leave every entry. Other parts import them by module path.

The first sort followed what hosts use. An export is stable when the docs, a README or an
example imports it or names it as something to call, when it is an event type constant or
payload, or when a stable export's type mentions it. It is advanced when another package,
a test outside its own package or the dev tools UI imports it, when it is an error class a
host may catch, or when an advanced export's type mentions it. Everything else is
internal. That gave 764 stable, 133 advanced and 227 internal exports.

`pnpm docs:api:check` fails on an export with no tag, more than one, or a tag that does
not match its entry. `API.md` labels each entry stable or advanced.

## Consequences

- A host that imports only from plain entries can take any minor release.
- Hiding an export is a breaking change, and showing one is not. The sort leans toward
  hiding, so an internal export a host turns out to need moves to an advanced entry in a
  minor release.
- Event type constants and payloads are stable, because the event log is a stored format
  that outlives any release.
- Before the public launch, the tiers can still change in a minor release, as every other
  breaking change can.
