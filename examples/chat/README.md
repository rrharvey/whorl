# A chat you can step through

The smallest thing that uses the whole stack: a SQLite file, a conversation tree, the default
assembly policy, and one `runTurn` per message you type. Nothing in `src/main.ts` is framework
code — it is what a host writes.

## Running it

Needs an API key. The Anthropic SDK reads `ANTHROPIC_API_KEY`; `CLAUDE_API_KEY` works too,
because that is what tends to already be in a `.env`.

```sh
pnpm build
pnpm chat
```

`pnpm chat` loads `.env` from the repo root if there is one. Without a key it stops and says so.

## Commands

| Command   | What it does                                                     |
| --------- | ---------------------------------------------------------------- |
| `/log`    | The run stream from the last turn, and its `context.assembled`   |
| `/verify` | Rebuilds that turn's payload from the record and checks the hash |
| `/tree`   | The path from the root to the head                               |
| `/help`   | The list                                                         |
| `/quit`   | Leave                                                            |

## What to look at

**`/log` after a turn.** Seven records on the run stream. The eighth event of the turn, the
assistant's `message.appended`, is not among them — it is on the conversation stream, because a
message the user has already read is not allowed to be missing after a crash.

**`/verify`.** The log never stored the bytes sent to the provider, only a hash of them. This
rebuilds the payload from `context.assembled` and compares. `replay` runs no estimator; it
applies the deviations that were recorded. A match means the hash covers the exact payload the
model saw.

Note what `verify` has to supply itself: the assembly config, including the system prompt text.
That is not in the record, which is why the example holds it in one constant. A host that
templates its prompt per turn has more to keep track of.

**Quit and start again.** The conversation resumes. The tree is a fold over the log, not
something held in memory, so there is nothing to reload.

## Settings

| Variable             | Default        |
| -------------------- | -------------- |
| `WHORL_DB`           | `data/chat.db` |
| `WHORL_CONVERSATION` | `conv_chat`    |

`data/` is gitignored. Delete the file to start over.

## What it does not do

No tools, no branching, no multi-step runs. `runTurn` is one step by design at this stage —
with no tools, nothing can ask for a second one.
