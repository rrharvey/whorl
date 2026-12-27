# The conversation

<!-- covers: packages/whorl/src/conversation/** packages/whorl/src/slots/** packages/whorl/src/run/state-reader.ts packages/whorl/src/run/state-writer.ts -->

When a user edits an old message or asks for a different answer, you may expect the old version to
be overwritten. Whorl never does that. It keeps the old message and starts a new branch beside it.
So a conversation is a tree of messages, and what the user sees is one path through it, from the
first message to the newest on the branch they are on.

Editing, regenerating, retrying and going back to any point all work this way. Nothing is lost, the
user can switch back at any time, and the audit trail stays true.

Beside the messages sit [slots](./glossary.md#slot): named pieces of state the model sees on every
step, such as the user's settings or the files they have open. Messages are only ever added, and a
slot's values come and go. Slots follow the branches too. A value set on one branch isn't there on
another.

This page explains how messages, branches and slots behave. The first part is background. The part
about slots is a reference for when you declare one, and says what each field in the declaration
does. [Tell your agent what it needs to know](./context-assembly.md) introduces slots with an
example.

## Messages and branches

- **A branch starts where the user changed something.** The path the user is on ends at its newest
  message, called the head.
- **Changes name the head they were made against.** If another tab has moved the conversation on,
  the change is refused and the app shows the new state, so nobody replies to something they haven't
  seen.
- **An answer the user stopped** stays in the tree, marked `interrupted`. The model doesn't see it
  unless you set `includeInterrupted`.
- **A summary** is a message of its own, and the messages it covers stay in the tree.
- **Messages are stored in Whorl's own format,** so you can change models in the middle of a
  conversation.

## Declaring a slot

| Field               | What it does                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `shape`             | `register` holds one value, and `set` holds many, each under a key                                                                     |
| `member`            | `value` for the text itself, `ref` for a reference a [resolver](./customizing-the-prompt.md#resolvers) reads                           |
| `scope`             | How long a value lasts. See below                                                                                                      |
| `addBy`, `removeBy` | Who may write and remove: `system`, `model`, `user`                                                                                    |
| `trust`             | `host` for your own text, `external` for anyone else's ([when to trust it](./customizing-the-prompt.md#when-to-trust-a-slots-content)) |
| `position`          | `before` or `after` the conversation                                                                                                   |
| `budget`            | How many of a set's values the model sees, newest first. All of them are kept                                                          |
| `order`             | `insertion`. `recency` is refused when the request is built                                                                            |
| `onRemoved`         | Required, and has no effect. Use `silent`                                                                                              |

`scope` takes one of three values:

- **`conversation`** lasts until something changes it, such as a user's settings.
- **`run`** lasts for one turn. Use it for anything that goes stale, such as search results.
- **`local`** belongs to a sub-agent and is never seen by the agent that started it.

## Writing to a slot

A `register` takes `state.set` and `state.clear`. A `set` takes `state.add`, `state.remove` and
`state.clear`.

| Who writes                                            | Writes as | The model sees it |
| ----------------------------------------------------- | --------- | ----------------- |
| A hook, with `context.propose`                        | `system`  | On the same step  |
| A tool, by returning `slots` with its result          | `model`   | On the next step  |
| Your server, with `appendSlotOperation` between turns | `user`    | On the next turn  |

A write the slot doesn't allow is refused, and the refusal is recorded. A tool that runs in the
browser can't write to a slot, because then anyone using the page could write to the prompt.

## Archiving

`ConversationWriter.archive` hides a conversation from lists and changes nothing else. It can still
take messages, and `unarchive` brings it back. To remove a conversation for good, see
[Deleting a conversation](./deleting-a-conversation.md).

The reasons are in records [0030](./decisions/0030-slot-state-is-replayed-along-the-path.md) and
[0050](./decisions/0050-archive-is-an-event-and-changes-only-listing.md).
