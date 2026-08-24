# Content parts

Everywhere content appears in an event, one type carries it: `ContentPart`. A message
body, a tool's arguments, and a tool's result are all lists of parts. Each part either
holds its bytes inline or points at a blob, a stored lump of content the event references
by address. Both variants carry the same metadata: the size, a hash, the media type, and
a list of tags saying what kind of content it is.

The tags drive redaction. Content with no tags is treated as sensitive, and every
projection withholds it until a tag says otherwise. Five tags ship with the framework,
stamped automatically when an event is emitted, so redaction never depends on a host
remembering to tag things. One tag is special: `secret`. A part tagged `secret` keeps
its metadata and a keyed hash, and the value itself is thrown away before the event is
written, so a credential never enters the log at all.

The hashes do two jobs. Plain content hashes drive the machinery: blob addressing,
duplicate detection, and the rebuild-and-compare check in
[`context-record.md`](./context-record.md). Keyed hashes, made with a secret key the host
holds, are what the audit trail keeps past deletion, because a plain hash of something
short and guessable can be reversed by hashing guesses.

## The shape

```
ContentPart =
  | { kind: "inline", data, mediaType, bytes, hash, tags[] }
  | { kind: "ref",    uri,  mediaType, bytes, hash, tags[], preview? }
```

Three properties matter more than the exact fields.

1. **The metadata is identical across both variants and never optional.** `bytes`,
   `hash`, `mediaType`, and `tags` let audit record proof, diagnostics record shape, and
   the client decide whether to fetch, none of them touching the blob store.
2. **Inline content is a reference with the bytes already there.** The size threshold
   that decides inline versus blob is host policy, not schema, so it can move in a point
   release. Two separate types would bake today's threshold into the public contract
   permanently.
3. **Consumers branch on the variant once, in a resolver.** Never at every place content
   is touched.

`preview` is debug-only. It holds the first few characters of a referenced blob, it
keeps a log file readable during development, and it is never legal to build state from.

## Blobs

**The blob is written first, the event second.** A crash between the two leaves an
orphaned blob, which is invisible and cleanable. The other order would leave an event
pointing at content that does not exist, with nothing recording what it was supposed to
be.

**Blobs are immutable, and each one is addressed by the hash of its content.** A mutable
reference would let an event's meaning change after the fact. Addressing by content hash
also gives audit tamper-evidence for free, because the hash in the event is the proof of
what the blob held.

**Every blob address starts with its conversation.** Duplicate content is stored once
within a conversation and never shared across conversations. We scoped it that way for
two reasons. First, shared storage leaks existence: if two conversations could share one
blob, a reader could learn that some content already exists elsewhere just by watching
whether a write stored new bytes, and that hole sits between two conversations inside
one tenant as much as between tenants. Second, the conversation is the unit of deletion, so
scoping blobs to it ties every blob's lifetime to the events that reference it. Deleting
the conversation removes its blobs in the same stroke, one retention clock covers blob
and event alike, and a reference inside a live conversation always resolves. The cost is
that content shared across conversations, like a product-wide prompt, stores one copy per
conversation. The saving that matters, one copy per run instead of one per step, still
happens within each conversation.

Encrypting blob content at rest is host policy. When a host turns it on, the address
stays the hash of the plaintext, so the hash still proves content and within-conversation
duplicate detection still works.

## Two kinds of hash

Plain content hashes serve the machinery: blob addresses, duplicate detection, and
reconstruction checks all use them, because that is how those mechanisms work.

Plain hashes are not a privacy control. A plain hash of short, guessable content, like an
email address, can be reversed by hashing candidate guesses, and can itself be personal
data. So the hashes the audit projection keeps past content deletion are keyed: computed
with a secret key the host holds, so a record can prove what content was without giving
anyone a guessing tool.

Two limits. A keyed hash is still a stable marker, so equal hashes mean equal content to
anyone holding two records. And it protects nothing once the key leaks. Key rotation and
key destruction are host policy these documents do not settle.

## Content tags

**Untagged content is treated as sensitive.** Every projection withholds it until a tag
says otherwise. That default had to be settled before the first event was persisted,
because events are permanent: default the other way and every untagged event leaks to the
least trusted consumers with no way to take it back. Over-redacting old data is
recoverable. Leaking it is not.

**Five tags ship with the framework**, from the first persisted event. A
default-sensitive rule with no tag vocabulary at all could not render a conversation,
because the user's own screen would refuse the user's own message, and the predictable
workaround, hard-coded per-type exceptions, would erode the rule into folklore.

| Tag            | Meaning                                                |
| -------------- | ------------------------------------------------------ |
| `user-content` | The user's own words and uploads                       |
| `model-output` | Text the model produced for the user                   |
| `internal`     | Reasoning, system prompts, scaffolding                 |
| `tool-io`      | Tool arguments and results                             |
| `secret`       | Credential-shaped content — dropped at emit, see below |

Three properties matter more than the names.

**The framework applies the baseline tags when it emits the event.** A user message gets
`user-content`, a reasoning block gets `internal`. Tagging cannot depend on hosts
remembering to do it. A host may refine a tag toward more restrictive, never less.

**Tags say what content is, never who may see it.** The tag is `internal`, never
`hide-from-client`. A tag is stamped into a permanent event, and visibility is per-sink
policy that can change next quarter.

**`secret` means the value is dropped before the write.** A secret-tagged part keeps its
metadata and its keyed hash, and the data is discarded before the event is written. The
event honestly records that a credential-shaped thing was there. The value never enters
the log, so backups, retention windows, and deletion have nothing to leak.

A `secret` tag arrives by declaration or by detection. Declaration means a tool marks its
own result, like a provisioning tool whose whole job is minting a credential. Detection
means host-supplied matching for pasted credentials, and it is best-effort. Nothing here
catches every secret. The rule that secrets never transit the model prevents the
systematic flow, and drop-at-emit contains the declared cases.

**Where a secret was, assembly renders a fixed marker.** The transcript node is
permanent, the value is gone, and the model will see something at that position: a
statement of kind, media type, and byte count, in the spirit of
`[secret removed: text/plain, 41 bytes]`. The wording is fixed by the framework, never
host-chosen, so that the recorded request hash covers it like everything else in the
payload. Let a host pick the wording, and rebuilding any conversation containing a secret
becomes host-specific.

## Who resolves what

Each projection declares what it may fetch and how much it inlines, through the same
mechanism as redaction. Resolution is a projection decision, never a storage one.

- The conversation resolves lazily, at context assembly.
- Audit wants the hash and the reference, and explicitly not the content.
- The client inlines text and references binary content.
- Diagnostics wants neither.

So audit gets proof of content, never content. When a user deletes a conversation, the
blobs go, and audit's references stop resolving. That is intended, and anyone expecting
to read message text out of an audit record in three years needs to know it now.

## Still to decide

**The extended tag vocabulary.** Finer categories, like kinds of personal data or
host-specific labels, and per-field tagging inside structured tool results. Consumers
ignore tags they do not recognize, so growing the set later breaks nothing, and deferring
costs nothing. The trigger is a host that needs a distinction the five tags cannot
express.
