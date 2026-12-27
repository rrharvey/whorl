# Deleting a conversation

<!-- covers: packages/whorl/src/conversation/destroy.ts packages/whorl/src/log/gate.ts packages/whorl/src/eval/erasure.ts packages/devtools/src/deletion.ts -->

When someone asks you to delete a conversation, two things have to happen. It has to disappear from
the app right away, and later the data itself has to be erased from the database. Whorl does these
as two steps, and only the first happens on its own when a user presses Delete in your app. Your
server has to ask for the second.

After both, nothing the user wrote is left in Whorl's tables. The audit trail and the cost figures
keep their rows, which hold ids, sizes and hashes and no messages. In the dev tools, Delete does
both steps at once.

## The two steps

**Step 1 marks it.** The conversation is hidden, no message can be added to it, and the model never
sees it again. The route `POST /conversations/:id/deletion` does this.

**Step 2 erases it.** The messages, files and events are removed for good. Your server asks for this
by calling `destroyMarkedConversation`, usually from a job that runs every so often.

The steps are apart because other parts of your app may still be reading. If you keep an audit trail
or cost figures, each is filled in by a [projection](./glossary.md#projection), code that reads the
conversation's events a moment after they are written. Erase too soon, and a slow reader would lose
events it can never get back. So step 2 checks first, and erases only when every reader you listed
has caught up.

## Erasing marked conversations

Call `destroyMarkedConversation` for each conversation that is marked. `findMarkedConversations`
lists them for one [tenant](./glossary.md#tenant), longest wait first, so a deletion can't be
forgotten.

<!-- docs-check setup
import { destroyMarkedConversation } from '@rharvey/whorl/conversation'
import type { HostRecorder } from '@rharvey/whorl/metrics'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
declare const driver: StorageDriver
declare const recorder: HostRecorder
declare const scope: ConversationScope
-->

```ts
const outcome = await destroyMarkedConversation({
  driver,
  scope,
  register: [{ reader: 'metrics' }, { reader: 'audit' }],
  erasers: [{ name: 'host-records', erase: (gone) => recorder.erase(gone) }],
  overdueAfterMs: 24 * 60 * 60_000,
})
```

The outcome says whether the conversation was erased or which readers it is still waiting for. When
it is waiting, try again later. A step 2 that has already finished is safe to run again.

### The readers to wait for

`register` lists every reader that must catch up first. There is no default, because Whorl can't
tell "I have no readers" from "I forgot to list them". Pass an empty list if you have none.

- **List metrics and audit** if you run them, and any reader of your own that keeps what it reads.
- **Leave out diagnostics and OpenTelemetry.** Diagnostics saves no place in the log, so it would
  hold up every deletion for good. OpenTelemetry keeps no records to lose.
- **A listed reader that has never run holds everything up.** To retire a reader, take it off the
  list, and don't use its name again.

### Your own tables

Whorl can't know about tables you keep yourself, such as a log of paid calls your tools made. Pass a
function for each in `erasers`, and Whorl calls it once the conversation is gone. If one fails, the
others still run, and the outcome says which one failed. Run step 2 again to retry it.

Whorl's own table of [outside calls](./host-records.md) needs an eraser too, as in the example.

### When a deletion is stuck

Set `overdueAfterMs` to be told when a deletion has waited too long. The outcome then names the
readers holding it up. Whorl still won't erase past a reader that is behind, because that reader's
missing records could never be worked out again. Fix the reader, or take it off the list. That
choice is left to a person on purpose
([record 0026](./decisions/0026-deletion-waits-for-a-register-of-readers.md)).

## Deleting from the dev tools

The Delete button in a conversation's header asks first, then marks and erases. These commands do
the same from a terminal:

- `whorl conversations delete <id>` marks and erases one conversation.
- `whorl conversations destroy` tries again for every one still waiting.
- `whorl health` lists the ones that are waiting.

The dev tools wait for every reader that has ever saved its place in the database. If you have
retired one, name the readers you still run in `readers` in the config.

## What is left afterward

- **The audit trail** keeps who asked for the deletion and when, and a size and a hash for each tool
  call's arguments and result. Its people are the ids you gave Whorl, never names or emails. To cut
  the last link to a person, delete your own record of which id is theirs.
- **Eval datasets** keep the copies they took when a case was captured. `sweepErasedSources` in
  `@rharvey/whorl/eval` finds the cases copied from erased conversations and clears them.
- **Backups** of your database are yours to expire.

A new conversation can't reuse an erased one's id.
