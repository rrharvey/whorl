# 0015. One function library, with the server and the CLI as thin front ends

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`devtools.md`.

## Context

The dev tools answer the same questions for two audiences. A person reads them in a
browser. A coding agent reads them from a terminal. Two implementations of "what did
this run cost" would drift apart.

## Decision

`@rrharvey/whorl-devtools` holds a library of functions that answer each question. The
HTTP server and the `whorl` CLI both call it and add nothing of their own. The CLI opens
the database itself and does not go through the server. The web UI lives in its own
package, `@rrharvey/whorl-devtools-ui`, and the server serves its built files.

The CLI prints JSON only, every output carries the ids the next command takes, and the
exit code carries the answer in `grep`'s convention.

## Consequences

- The web UI and the CLI cannot disagree, because they run the same code.
- A coding agent can use the CLI when no server is running.
- The UI's bundler and framework stay out of packages other code imports.
- A person who wants a table uses the web UI, or pipes the JSON through `jq`.

## Options rejected

- **A CLI that talks to the server.** A tool that works only while a server happens to be
  running is one a coding agent learns to avoid.
- **A `--json` flag beside a human format.** Two renderings of one answer drift apart.
