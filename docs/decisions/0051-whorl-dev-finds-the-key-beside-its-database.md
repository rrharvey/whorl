# 0051. whorl-dev finds the secret key beside the database it opens

**Status:** accepted. Recorded on 2026-12-06 from
[#154](https://github.com/rrharvey/whorl/issues/154).

## Context

`whorl-dev` needs a secret key to hash dropped secrets, and keeps it in a file named
after the database, `<database>.secret-key`. The config builder `agentServeConfig` read
or wrote that file as the config loaded. It knew only the config's `db`, and Node
resolved that from the folder `whorl-dev` started in. `whorl-dev` resolved the same `db`
from the config file's folder, and let `--db` win over it. So a run from another folder,
or with `--db`, found no key and silently made a new one. Hashes made with the first key
could no longer be checked.

## Decision

`whorl-dev` finds the key itself, after it has worked out which database to open.
`agentServeConfig` reads and writes no files, and leaves `secretHashKey` out of the host
it builds. A config that sets `secretHashKey` still wins. When the database already
exists and has no key, `whorl-dev` warns loudly that old hashes can no longer be checked.
When a key sits where the config's `db` points from the starting folder, with no
database beside it, `whorl-dev` stops and says to move it.

## Consequences

- One piece of code decides the database path, and the key follows it.
- Loading a config has no side effects, so the `whorl` CLI can load it without leaving a
  key file behind.
- `secretHashKey` is optional in what a config gives `whorl-dev`. A `--host-module` file
  that meant to pass its own key and forgot no longer fails at startup. `whorl-dev`
  gives it a key file instead, and says where.

## Options rejected

- **Pass the key's location from the config, and load it later.** The config would still
  have to guess the database path, which is the guess that went wrong, and `--db` could
  still disagree with it.
- **Refuse to start when an existing database has no key.** It protects the old hashes,
  but leaves a developer who has truly lost the key with no way forward except deleting
  the log. A warning keeps them working and says what was lost.
