---
name: docs-review
description: Find sentences in Whorl's docs that the code contradicts, and fix them. Use before opening a pull request that changes code, before a release, or to check named pages.
---

# Docs review

Find sentences in the docs that are no longer true, and fix them. `pnpm docs:check` already
catches broken links, missing names and examples that do not compile. It cannot tell that a
well-formed sentence is false, so that is the whole job here.

## Choose what to check

- **A branch**, before its pull request. This is the default. Compare it with `origin/main`.
- **A release.** Compare with the last version tag, such as `v0.5.0`, to catch what earlier
  pull requests missed.
- **Named pages**, when someone asks about them. Skip steps 1 and 2 and check every claim on
  those pages. This is the only way to find a sentence that was wrong before the changes you
  are comparing.

## Steps

1. **List the facts that changed.** Read the diff of the code, without the tests. Write down
   each fact a reader could notice: a name, a default, a limit, an error, a behavior added,
   changed or removed. A change with none, such as a refactor, needs no review, so say so and
   stop.
2. **Find where the docs state each fact.** Start with `pnpm docs:affected`, or
   `pnpm docs:affected <tag>` for a release. It lists the pages that name the changed files, and
   it can miss a page that repeats the fact without naming its code. So also search `docs/`, every
   `README.md` and `site/` for the old name or value, and for the plain words a page would use.
   Leave out `docs/decisions/`, because records are never rewritten, and the pages under
   `docs/reference/api/`, because they are generated from the code comments.
3. **Check each claim against the code.** Take one page at a time and go through it paragraph by
   paragraph, including reasons given in passing and claims about storage, audit and deletion.
   Read the code that does the thing, never only its
   comment, its test's title or another page, because those go stale too. Look hardest at
   sentences with "never", "always", "only", "every", "no" or "cannot", at numbers and defaults, at
   lists that claim to be complete, and at who or what does the action. A claim can be true of
   one path and false of another, so follow every path that could break it.
4. **Keep only what you can prove.** A finding needs the sentence and the line of code that
   contradicts it. If you cannot find that line, list the sentence as unsure and leave it as it is.
   A sentence you would only word differently is not a finding.
5. **Fix each finding** with the smallest edit that makes it true, in the page's own voice
   ([`docs/writing.md`](../../../docs/writing.md)). For a new behavior no page mentions, report it
   and do not write a page, because the docs are kept small on purpose. If the code looks wrong
   and the page right, report that and change neither.
6. **Clean up.** When the change settles a GitHub issue, remove its line from any "Open issues"
   list. Then run `pnpm docs:check`.

## The report

```
Docs review: <what was checked>

Fixed
- docs/<page>.md:N: "<the false sentence>"
  Code: <path>:<line>, <what it does instead>

Unsure
- docs/<page>.md:N: "<sentence>" (<what you could not settle>)

Not documented
- <behavior no page mentions>

Read: <pages checked in full>
Not read: <pages that may be affected and were not checked>
```

Leave out a section with nothing in it, except the last two. Always say which pages you did not
get to, because a reader takes silence to mean the page was checked.
