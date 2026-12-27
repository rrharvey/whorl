# Content parts

<!-- covers: packages/whorl/src/events/** packages/whorl/src/conversation/content.ts packages/whorl/src/run/content.ts -->

Everywhere content appears in an [event](./glossary.md#event), one type carries it: `ContentPart`. A message
body, a tool's arguments and a tool's result are all lists of parts. Read this page to
learn how content is stored, what the [tags](./glossary.md#tag) on it mean, and how a secret stays out of the
log.

A part either holds its bytes inline or points at a [blob](./glossary.md#blob), content stored beside the [log](./glossary.md#log)
and referred to by address. Both kinds carry the same metadata: the size, a hash, the
media type, and a list of tags that say what kind of content it is.

The tags drive redaction. Every reader treats content with no tags as sensitive and
withholds it until a tag says otherwise. Whorl stamps five tags when it writes an event,
so redaction never depends on a [host](./glossary.md#host) remembering to tag. A part tagged `secret` keeps its
metadata and a keyed hash, and Whorl throws the value away before the event is written,
so a credential never enters the log.

The hashes do two jobs. Plain hashes address blobs, find duplicate content, and let the
dev tools check a rebuilt request ([`context-record.md`](./context-record.md)). Keyed
hashes, made with a secret key the host holds, stand in for content tagged `secret`. A plain
hash of short, guessable content can be reversed by hashing guesses. A keyed hash cannot be,
without the key.

## The shape

```
ContentPart =
  | { kind: "inline", data, mediaType, bytes, hash, tags[], name? }
  | { kind: "ref",    uri,  mediaType, bytes, hash, tags[], name?, preview? }
```

- **Both kinds carry the same metadata, and none of it is optional.** Audit can record
  proof, diagnostics can record the shape, and a client can decide whether to fetch, all
  without reading a blob.
- **The size that decides inline or blob is host policy.** It is not part of the type, so
  it can change in any release.
- **Readers branch on the kind once, in a resolver,** never at every place content is
  used.
- **`name` is the file name content arrived with.** A file a user sends keeps its name,
  so the model and a client can tell two files apart. Content that was never a file has
  none.
- **`preview` is for debugging only.** It holds the first few characters of a blob, so a
  log stays readable in development. Never build state from it.

[`ContentPart`](./reference/api/@rharvey/whorl/events.md#contentpart) in the API
reference has the full type.

## Blobs

- **Whorl writes the blob first and the event second.** A crash between the two leaves an
  unused blob, which harms nothing. The other order would leave an event pointing at
  nothing.
- **A blob never changes, and its address is the hash of its content.** An event's
  meaning cannot change after the fact, and the hash in the event proves what the blob
  held.
- **Every blob belongs to one [conversation](./glossary.md#conversation).** The same content is stored once within a
  conversation and never shared across conversations. Deleting the conversation deletes
  its blobs. Content repeated across conversations, such as a shared prompt, is stored
  once per conversation.
  [Record 0007](./decisions/0007-blobs-live-and-die-with-their-conversation.md) explains
  why.
- **Encryption at rest is host policy.** With it on, the address is still the hash of the
  plain content, so proof and duplicate detection still work.

- **A file is always a blob, whatever its size.** Before each step the run reads every
  blob on the path back and sends its bytes, so the request can be rebuilt from the log
  alone ([`images-and-files.md`](./images-and-files.md)).

[`storage.md`](./storage.md#blobs) covers how a driver stores blobs.

## Keyed hashes

Only content tagged `secret` gets a keyed hash. All other content has a plain hash, and the
audit trail keeps whichever one the event carried after the conversation is deleted. So an
audit record of a short tool argument, such as a yes or a postcode, can be guessed by hashing
likely values. Tag a value `secret` when that matters.

A keyed hash has two limits:

- A keyed hash is still a stable marker. Two records with equal hashes held equal
  content.
- It protects nothing once the key leaks. Rotating and destroying the key is the host's
  job.

## Tags

| Tag            | Meaning                                             |
| -------------- | --------------------------------------------------- |
| `user-content` | The user's own words and uploads                    |
| `model-output` | Text the model produced for the user                |
| `internal`     | Reasoning, system prompts, scaffolding              |
| `tool-io`      | Tool arguments and results                          |
| `secret`       | Credential-shaped content, dropped before the write |

- **Untagged content is sensitive.** Events are permanent, so if untagged meant visible,
  every early event would leak to the least trusted reader when the tag list grew.
- **Whorl applies the base tags when it writes the event.** A user message gets
  `user-content`, and a reasoning block gets `internal`. A host may make a tag stricter,
  never looser.
- **A tag says what content is, never who may see it.** The tag is `internal`, never
  `hide-from-client`. Who may see what is each reader's policy, and it can change.

[Record 0038](./decisions/0038-untagged-content-is-sensitive.md) explains these rules.

### Secrets

A part tagged `secret` keeps its metadata and keyed hash, and its value is dropped
before the event is written. The event still says something credential-shaped was there.
Backups, retention and deletion have no value to leak.

A part becomes `secret` in two ways. A tool declares it on its own result, such as a tool
that creates an API key. Or host code detects a pasted credential, which is best effort.
Nothing catches every secret, so keep credentials away from the model: a tool should read
them from host configuration.

Where a secret was, the default policy shows the model a fixed marker, such as
`[secret removed: text/plain, 41 bytes]`. Whorl fixes the wording, so the recorded
request hash covers it and any host can rebuild the request.

## Who reads content

Each reader declares what it may fetch, through the same tags:

- The conversation reads content when it builds a request.
- Audit keeps the hash and the reference, never the content.
- The client gets text inline and fetches binary content by reference.
- Diagnostics gets neither.
- A scorer gets neither by default. One that declares tools and tags gets those tools'
  arguments and results ([`evals.md`](./evals.md)).

Audit holds proof of content, never content. When a conversation is deleted, its blobs
go, and audit's references stop resolving. Do not plan to read message text out of an
audit record years later.
