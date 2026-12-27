# Keeping secrets out of the log

<!-- covers: packages/devtools/src/secret-key.ts packages/devtools/src/serve.ts packages/whorl/src/agent/index.ts packages/whorl/src/conversation/content.ts packages/whorl/src/run/content.ts -->

Whorl saves everything an agent does, for good. That is a problem when an API key or a password
turns up in a conversation, because you don't want either one sitting in a database.

So you can tag a piece of content `secret`. Whorl then throws the value away before anything is
written, and keeps only its size and a fingerprint. The fingerprint is made with a key that only you
hold, kept in a file.

This page shows how to mark something as a secret, and how to look after that file. A server with
real users passes its own key from its own secret store, as the end of the page describes.

## Looking after the key

The fingerprint is a keyed hash. Anyone with the key can later check whether a value they have
matches. Without the key, it is useless to a thief.

You already have this key. The first time `whorl-dev` runs, it writes two files side by side: the
database, such as `data/agent.db`, and the key, `data/agent.db.secret-key`. Three rules cover nearly
everything:

- **Keep the two files together.** Back them up together, move them together, delete them together.
- **Never commit the key to git.**
- **Never delete only the key.** Nothing can bring it back, and nobody could check the old
  fingerprints again.

## Marking a value as secret

Your code marks text as secret when it builds it, with `inlineText(text, ['secret'])` from
`@rharvey/whorl`. That works for text a [hook](./customizing-the-prompt.md#hooks) adds to the
conversation and for a value written to a slot. The model then sees a marker in its place, such as
`[secret removed: text/plain, 41 bytes]`.

Two things are saved as they are, so keep secrets out of them:

- **What a tool returns.** A tool's result is plain text, and it has no way to mark part of it. If
  a tool creates an API key, have it store the key and return only where to find it.
- **What a user types.** Whorl doesn't look through messages for passwords.

The safest approach is to keep secrets away from the model entirely. A tool should read the keys it
needs from your server's settings, and never take one as an argument.

Everything that isn't marked gets a plain hash. The audit trail keeps that hash even after a
conversation is deleted, and somebody could work out a short value, such as a postcode, by hashing
likely ones.

## Where whorl-dev keeps the key

Always beside the database it opens, under the same name with `.secret-key` on the end. The `db`
path in a config file is read from the config file's folder. `--db` is read from the folder you
start in. With `--db :memory:`, both the database and the key are gone when `whorl-dev` stops.

Only your user account can read the file. If your config sets its own `secretHashKey`, `whorl-dev`
uses that and writes no file.

If you rename `data/a.db` to `data/b.db`, rename the key to `data/b.db.secret-key`. To start over
with an empty database, delete both files.

## When the key is missing

`whorl-dev` makes a new key so that it can start. If the database is new, nothing is lost. If it
already held conversations, `whorl-dev` warns you that nobody can check the old fingerprints.

If you still have the old key file, stop `whorl-dev` before you send another message, copy the old
file over the new one, and start again.

`whorl-dev` may instead stop and name two paths. That means it found a key file with no database
beside it, which is almost always the key you are missing. Move it to the path it asks for.

## On your own server

Pass `secretHashKey` to `createHttpHost`, loaded from wherever you keep secrets.
[A minimal server](./hosting.md#a-minimal-server) shows the call. A key
has an `id` and at least 32 random bytes.

- **Give a new key a new `id`.** Each fingerprint names the key that made it, so you can change
  keys and still check the old ones with the old key.
- **Keep an old key for as long as you may need to check its fingerprints.** They stay in the audit
  trail after a conversation is deleted.

[`SECURITY.md`](../SECURITY.md) lists the other limits to know before you serve real users.
