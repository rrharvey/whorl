# 0078. Rules and skills for coding agents live in shared files

**Status:** accepted. Recorded on 2026-12-27.

## Context

Contributors use many coding agents, and each looks for its instructions in its own place.
The rules for this repository were in `CLAUDE.md` and the skills in `.claude/skills/`, so an
agent other than Claude Code started with neither.

## Decision

The rules live in `AGENTS.md` and the skills in `.agents/skills/`, the places most agents read.

- **`CLAUDE.md` imports `AGENTS.md`** and adds only what is true in Claude Code alone.
- **`.claude/skills/` holds a link to each shared skill,** because Claude Code looks there.
  `pnpm docs:check` fails when a link is missing.
- **Shared skills use plain instructions,** with no field or placeholder that one product owns.

## Consequences

- Each rule has one copy, so agents cannot follow different versions of it.
- A Git checkout on Windows may write the links as text files. Claude Code misses the skills
  there until symlinks are turned on.

## Options rejected

- **Dropping `CLAUDE.md`.** Claude Code reads `AGENTS.md` directly only since version 2.1.277,
  from September 2026. The import works in older versions too.
- **A settings file for every agent.** Each one is another file to keep right.
- **A formatting hook for each agent.** `pnpm format` does the same job, and `pnpm lint` catches
  a file that was missed.
