# The inspector

<!-- covers: packages/devtools/ui/src/** packages/devtools/src/context.ts packages/devtools/src/timeline.ts packages/devtools/src/runs.ts packages/devtools/src/report.ts packages/devtools/ui/src/run-report.ts -->

You sent your agent a message and the answer was wrong, slow or expensive. The inspector is where
you find out why. It is the large column beside the chat in `whorl-dev`, and it shows everything the
agent did as an outline you open one row at a time.

It is built to answer three questions:

- **What exactly did the model receive?** Open a step's **Request**.
- **What did it use, and what did that cost?** Open **Usage**, or a run's **cost** row.
- **Where did the time go?** Look at the bars, or a run's **time** row.

Each message you send starts a [run](./glossary.md#run). Under a run are its
[steps](./glossary.md#step), one for each call to the model, and the tools that call asked for. All
rows start closed, and a closed row still shows its result, tokens, cost and time.

Two things to know before you read a figure. Labels are the names Whorl uses in its own records,
such as `stopReason`, so you can search the code or the log for one. Hover over a label for an
explanation. And nothing is guessed: a number that wasn't recorded says `not reported`, and a call
with no known price says `unpriced`. The one exception is a token count marked `est.`

## Finding your way around

- **Click a row** to open or close it. Alt-click opens everything under it.
- **From the chat**, click "inspect" on a tool call, or a run's line, to jump to its row.
- **Keys:** `j` and `k` move up and down, the left and right arrows close and open.
- **Maximize** gives the inspector the whole window, which helps with a long request.
- **The address bar** keeps track of the open row, so you can bookmark it.

## A step

### Request

This is the request the model received, rebuilt from the log. Whorl kept a hash of the exact bytes,
and the first line says whether the rebuild matches it. If it matches, you are reading exactly what
was sent. If it doesn't, a warning says so. If it can't be rebuilt, usually because a
[slot](./glossary.md#slot)'s source text has changed, you see the parts that were recorded.

**Parts** shows the request piece by piece: the system prompt, the conversation, the slots, then the
tools and settings. Marks point out what isn't obvious:

- `added by assembly`: Whorl wrote this part, such as the list of skills.
- `kept`: old, and still sent because a tool sets `keepNewestResults`.
- `cache breakpoint`: the model service was asked to cache up to here.
- `drifted`: the source of this slot value has changed since.
- `summary of`: this text stands in for older messages.

**Body** shows the raw request, with search and a copy button.

### Response, Usage, Timing and Diff

- **Response** shows why the model stopped, what it wrote, the tools it asked for, and any error. If
  a [check on the reply](./checking-a-reply.md) ran, its verdict is here too.
- **Usage** lists each kind of token with its price.
- **Timing** splits the call into building the request, waiting for the first token, and writing. It
  lists every retry.
- **Diff** compares the request with the one before it. Model services charge less for a start that
  hasn't changed, so look here when caching isn't helping. It shows the first place the two differ.

## A tool call

- **Input** is what the model asked for.
- **Output** is the result the model read, how long the tool took, any error, and any
  [outside calls you recorded](./host-records.md).
- **Timing** lists the call's events. Calls that ran at the same time show their place, such as
  `2/3`.

## Rows about the whole run

- **start and end**: how the run started and ended, who asked for it, and the error if it failed.
- **waiting on**: a form or Approve and Decline buttons, when the run needs a person.
- **time**: where every millisecond went. The parts add up to the run's full time.
- **cost**: the full cost and what makes it up.
- **deviations**: what Whorl left out or changed in the requests, such as old messages that didn't
  fit.
- **context check**, **scores** and **try again**: check every request, see [eval](./evals.md)
  scores, and run the message again with your current code.

### How cost adds up

A run's cost counts its own model calls, the outside calls you recorded, and any run it started,
such as a summary. Each is counted once. A total that is missing something says so. It shows "at
least" or ends in a plus sign, and hovering says what is missing. Without a
[price list](./configuring-an-agent.md#showing-what-it-costs), you see tokens and no money.

### How time adds up

Each moment goes to the innermost thing that was running. An outside call's time is part of its
tool's time, and isn't added again. The wait for a person has its own part, so a run that waited an
hour for an approval doesn't look slow.

## The whole conversation

Click the cost at the top of the page. You get every run with its cost and time, and tables of where
the money went by model, by tool and by outside service.

## The same answers in the terminal

Each section ends with the command that prints the same thing as JSON, with a copy button. A coding
agent can run them to look into a problem on its own:

- `whorl runs request` prints the rebuilt request.
- `whorl runs report <runId> --conversation <id>` prints a run's cost and time.
- `whorl conversations report <conversationId>` does the same for a conversation.
- `whorl runs trace <runId> --step N` prints one step.

Add `--config <path>` to include prices and your recorded outside calls.

## Open issues

- Provider request id ([#77](https://github.com/rrharvey/whorl/issues/77))
- Time for each hook and resolver ([#83](https://github.com/rrharvey/whorl/issues/83))
- A run id for slot resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
- Time to first token of the last attempt ([#85](https://github.com/rrharvey/whorl/issues/85))
- The tool call that started a run beneath ([#86](https://github.com/rrharvey/whorl/issues/86))
- Budget fill, with a budget that fits the model
  ([#117](https://github.com/rrharvey/whorl/issues/117))
