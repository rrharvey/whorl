# Keeping the secret key

<!-- covers: packages/devtools/src/secret-key.ts packages/devtools/src/serve.ts packages/whorl/src/agent/index.ts -->

The first time `whorl-dev` runs, it writes two files: the database, such as
`data/agent.db`, and a development key beside it, `data/agent.db.secret-key`. It serves
that one database on your machine. Keep the key for
as long as you keep the database. Back the two up together, move them together, and
never delete the key on its own. This page says what the key protects, where `whorl-dev`
looks for it, and what to do when it goes missing.

Whorl uses the key to make keyed hashes. When content is tagged `secret`, such as an API
key a tool created, Whorl throws the value away before it writes the
[event](./glossary.md#event) and keeps only a keyed hash of it. Later, anyone who holds the
key can hash a value and see whether it matches, so the [log](./glossary.md#log) can still
prove what the secret was without storing it. Without the key, nobody can make that
check, including you. Nothing in the database can bring the key back.

`whorl-dev` looks for the key beside the database it opens, as `<database>.secret-key`.
It finds the file from the database path it has worked out, so a run started from any
folder, with or without `--db`, uses the right key. When the file is missing,
`whorl-dev` generates a new key and warns you. The new key works for new hashes, but
nobody can check a hash made with the lost key.

A [host](./glossary.md#host) that serves real users does not use the file. It loads its
key from its own secret store and passes it as `secretHashKey`.

## What the key protects

- **A secret's value never reaches the log.** Whorl keeps the part's size, its media type
  and a keyed hash, in the form `hmac-sha256:<key id>:<hash>`.
  [`content-parts.md`](./content-parts.md#secrets) explains how a part becomes `secret`.
- **The key makes a short secret hard to guess.** A plain hash of a six-digit code can be
  reversed by hashing all million codes. A keyed hash cannot be, without the key.
- **The key lives outside the database for the same reason.** A copy of the database
  alone must not be enough to test guesses against the secrets it once held.
- **Each hash names the key that made it.** The key id is worked out from the key's
  bytes, so a new key always gets a new id, and a hash never points at the wrong key.

## Where whorl-dev keeps it

The key file always sits beside the database `whorl-dev` opens. The config's `db`
resolves from the config file's own folder, and `--db` from the folder you start in.

| How you start `whorl-dev`                                    | Database                     | Key                                     |
| ------------------------------------------------------------ | ---------------------------- | --------------------------------------- |
| `whorl-dev --config whorl.config.ts`, with `db: 'data/a.db'` | `data/a.db` by the config    | `data/a.db.secret-key` by the config    |
| `whorl-dev --config ../app/whorl.config.ts`, same `db`       | `../app/data/a.db`           | `../app/data/a.db.secret-key`           |
| `whorl-dev --db scratch.db`                                  | `scratch.db` where you start | `scratch.db.secret-key` where you start |
| `whorl-dev --db :memory:`                                    | In memory                    | In memory, gone when it stops           |

- **Only you can read the file.** `whorl-dev` writes it with owner-only permissions,
  because it is the one file in the setup worth stealing.
- **A key in the config wins.** When the config's `hostOptions`, or a `--host-module`
  file, sets `secretHashKey`, `whorl-dev` uses that key and writes no file.

## Keeping it safe

- **Keep it out of git.** Add the data folder to `.gitignore`. Anyone who holds the key
  and a copy of the log can test guesses against the dropped secrets.
- **Back it up with the database.** A restored database without its key is a log whose
  secret hashes nobody can check.
- **Move it with the database.** If you rename `data/a.db` to `data/b.db`, rename the key
  to `data/b.db.secret-key`.
- **Start over by deleting both.** To get an empty log, delete the database and its key
  together. That loses nothing extra, because a hash never outlives its database.
  Deleting only the key is the one mistake that loses something.

## When the key is missing

**The database is new.** `whorl-dev` generates a key, writes the file, and prints where
it went. Nothing is lost.

**The database already exists.** `whorl-dev` still generates a key, so it can start, and
warns that nobody can check hashes made with the earlier key. If you still have
the earlier key file, stop `whorl-dev` before you send a message, copy that file over the
new one, and start it again. Every hash made in between would name the new key, so the
sooner you swap it back the less you split.

**A key sits where no database is.** `whorl-dev` also looks at the config's `db` read
from the folder you started in. When a key file is there with no database beside it,
that file is almost always this log's key. `whorl-dev` stops, names both paths, and asks
you to move the file beside the database, so it never makes a second key for the same
log. [Record 0051](./decisions/0051-whorl-dev-finds-the-key-beside-its-database.md)
explains why `whorl-dev`, and not the config, finds the file.

## In production

A host that serves real users passes `secretHashKey` to `createHttpHost` from its own
secret store, as
[`configuring-an-agent.md`](./configuring-an-agent.md#running-it-as-a-service) shows.
The key has an `id` and at least 32 random bytes.

- **Give a new key a new id.** Each hash names its key's id, so hashes made before a
  change of key stay checkable with the old key.
- **Keep old keys for as long as you keep their hashes.** Audit keeps the keyed hash of a dropped secret after its
  conversation is deleted, so a key you destroy takes the ability to check those
  hashes with it. Destroying a key on purpose is the host's call.

[`SECURITY.md`](../SECURITY.md) lists this key among the limits a host should know before
it serves real users.
