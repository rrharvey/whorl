# A chat you can step through

The smallest thing that uses the whole stack: a SQLite file, a conversation tree, the default
assembly policy, and one `runTurn` per message you type. Nothing in `src/main.ts` is framework
code — it is what a host writes.

## Running it

Needs an API key. The Anthropic SDK reads `ANTHROPIC_API_KEY`; `CLAUDE_API_KEY` works too,
because that is what tends to already be in a `.env`.

Also needs `WHORL_SECRET_HASH_KEY`, which is what hashes the proof left behind when content is
thrown away for being a credential. Make one once and keep it:

```sh
echo "WHORL_SECRET_HASH_KEY=$(openssl rand -hex 32)" >> .env
```

Keep it out of the database file, since that is the thing it protects, and do not regenerate it
per run — the hashes it produces are written into permanent events, so a new key leaves the old
records impossible to check.

```sh
pnpm build
pnpm chat
```

`pnpm chat` loads `.env` from the repo root if there is one. Missing either value stops it with
a message saying which.

## Commands

| Command    | What it does                                                     |
| ---------- | ---------------------------------------------------------------- |
| `/log`     | The run stream from the last turn, and its `context.assembled`   |
| `/verify`  | Rebuilds that turn's payload from the record and checks the hash |
| `/cost`    | What the metrics projection says this conversation has spent     |
| `/audit`   | What the audit projection kept, and on whose authority           |
| `/diag`    | The last diagnostics records, and how far the readers are behind |
| `/stalled` | Runs whose record ends on a model call that never came back      |
| `/tree`    | The path from the root to the head                               |
| `/help`    | The list                                                         |
| `/quit`    | Leave                                                            |

## What to look at

**`/log` after a turn.** Seven records on the run stream for a turn with no tool call. The
eighth event of the turn, the assistant's `message.appended`, is not among them — it is on the
conversation stream, because a message the user has already read is not allowed to be missing
after a crash.

**Ask it the time somewhere.** "What time is it in Tokyo?" makes the model call `current_time`,
which makes the loop take a second step. `/log` then shows the lifecycle: `tool.call.requested`,
`tool.call.started` with its `idempotencyKey`, `tool.call.completed`, and a second
`step.started`. The tool is offline and not effectful, so nothing had to sync before it ran —
swap `effectful: true` into its declaration and the `tool.call.started` becomes a barrier the
run waits on.

**`/verify`.** The log never stored the bytes sent to the provider, only a hash of them. This
rebuilds the payload from `context.assembled` and compares. `replay` runs no estimator; it
applies the deviations that were recorded. A match means the hash covers the exact payload the
model saw.

Note what `verify` does **not** supply itself. The system prompt text, the tool schemas,
`includeDate`, and `includeInterrupted` all come off the record, so the rebuild never trusts
the example's own `ASSEMBLY` constant or tool registry to still hold what the turn was sent
with. That is what lets a host template its prompt or edit a tool and still rebuild months
later. A record either states a big field in full or points back at the step that did —
`/verify` follows that one hop and checks the pointer's hash against the statement it names.
`budgetLimit` is left out and does not matter: `replay` runs no estimator, so it cannot reach
the bytes.

**`/cost`, and the `metered:` line after every turn.** Both come out of a metrics projection
reading the same log, never off `runTurn`'s return value. The point is that the two agree: the
projection has no privileged access to the turn, it follows the conversation, finds each run's
stream on its own, and derives latency and time-to-first-token from timestamps two events apart.
If those numbers ever disagree with what the turn actually did, the projection is wrong and this
is where it shows — the same reason `/verify` rebuilds a payload rather than trusting one.

The rows go in the same file as the log, through `@rharvey/whorl/sqlite-stores`, so one path
holds this example's whole state. That is what lets the checkpoint be real: the store writes its
rows and its position in one transaction, and a restart picks up where it stopped rather than
folding the conversation from the beginning every time. A store that kept its rows in memory
could not do that — it would have to claim to save a checkpoint and save none, because a durable
checkpoint against rows that vanish means the next start folds nothing while the checkpoint
insists it was all read.

The prices are this example's own made-up rates, in `PRICES` at the top of `main.ts`. The
framework ships none: a price table maintained inside it would be wrong within a quarter, and
wrong where being wrong costs money. Delete the sheet and every figure comes back as `unpriced`
with a reason, while the tokens and timings still land.

**`/audit`.** A second reader of the same log, with its own name, its own checkpoint, and its
own table. Ask it the time somewhere and then run it: three records for one tool call, each
naming who acted and under which run.

What is not there is the point. The arguments went in and the result came back, and neither
appears — each is a media type, a size, a hash, and the tags the content carried. That is enough
to prove what was there after the content itself is deleted, which is what lets a trail outlive
the conversation it describes without being a copy of it.

Two filter versions get printed, and the difference is the point. The header says what this
build filters at; the footer says what the records on screen were actually written under.
Widening the scope means a new version, so a trail written before the widening says so rather
than claiming a scope it was never written with — otherwise "why is this missing from audit"
stops having an answer.

`/audit` prints at most twenty records and says so when there are more. The trail is the one
table here with no ceiling: it is meant to outlive the conversation, so it only ever grows.
Counting it before reading it is why `SqliteAuditStore` has a `count` separate from `records`.

Both projections now keep what they read, so either could be registered with the deletion gate,
which waits for every registered reader's checkpoint before anything is physically destroyed.
This example wires no deletion, so the question does not arise here — but the reason it _could_
is that the rows are durable. A reader that kept nothing must never gate: a gating reader is one
that genuinely kept what it read.

Try quitting and starting again with `/audit`. The trail is still there and the projection folds
only what is new, which is the difference a real checkpoint makes.

**Quit and start again.** The conversation resumes. The tree is a fold over the log, not
something held in memory, so there is nothing to reload.

## Settings

| Variable                | Default        |
| ----------------------- | -------------- |
| `WHORL_DB`              | `data/chat.db` |
| `WHORL_CONVERSATION`    | `conv_chat`    |
| `WHORL_SECRET_HASH_KEY` | none, required |

`data/` is gitignored. Delete the file to start over.

## What it does not do

No branching, no suspension. There is one tool, which is enough to make the loop take a second
step, but nothing here hands work to a client and waits.
