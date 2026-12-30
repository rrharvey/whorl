# Metrics and cost

<!-- covers: packages/whorl/src/metrics/** -->

Once real people use your agent, you will want numbers: what it costs, how long people wait, and how
often something fails. Whorl works these out from the [log](./event-log.md) it already keeps, so
there is nothing to add to your agent. You turn them on in your server and give Whorl a list of
prices.

You may not need this page yet. While you develop, `whorl-dev` shows the same figures for each
message, and needs only the prices.

## How far to trust the numbers

- **Costs can be worked out again.** The log holds token counts and never a dollar amount. Whorl
  multiplies them by your prices when it writes the metrics, so a price that was wrong or has
  changed can be put right.
- **Whorl never guesses at a cost.** A model that isn't in your list shows as `unpriced`, with the
  reason. A call that may have been charged but reported no usage is counted as `unmetered`. Treat
  both as "at least this much", above all if you use the numbers for a spending limit.
- **Your tools' spending isn't included.** Whorl can't see it, so [record that
  yourself](./host-records.md). A model call your tool makes is recorded there too, with its
  tokens, its request and its response, and never in these tables.

Whorl ships no prices of its own, because they change and yours may be negotiated. It writes rows to
a table and stops there. Charts, alerts and how long to keep the rows are up to you.

## Turning it on

Add the metrics projection to your server, as [Hosting](./hosting.md#metrics-audit-and-tracing)
shows, with a store for the rows. `@rharvey/whorl/sqlite-stores` and
`@rharvey/whorl-postgres/stores` have one each.

## Prices

<!-- docs-check setup
import { staticPriceSheet } from '@rharvey/whorl/metrics'
-->

```ts
const prices = staticPriceSheet({
  prices: {
    // the provider's id, a slash, then the model's exact name
    'anthropic/some-model': {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  meters: { 'forecast-query': { perUnit: 0.002 } }, // for your own recorded calls
})
```

Pass it as `prices`. Copy the rates from your provider's price page. Leave out the cache rates and
any call that used the cache is `unpriced`. Every cost is stamped with a version made from the
prices, so you can tell which list it came from.

The four counts never overlap: `inputTokens` leaves out anything read from the cache or written to
it. `reasoningTokens` is a part of `outputTokens`.

## What is measured

| Number                      | What it means                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Model time                  | From sending the request to the full answer, with any retries                                                     |
| `retryCount`, `retryWaitMs` | How often a call was tried again, and how long it waited. A slow call may only have been waiting for a rate limit |
| Time to first token         | Measured on your server. The user also waits for the network                                                      |
| Tool time                   | From start to result                                                                                              |
| Steps per run               | How many times the model was called for one message                                                               |
| Failures                    | Each with its error code                                                                                          |

A run that waited for a person records that wait apart, so it doesn't count as slow work. A run cut
off by a crash is closed by [recovery](./crash-recovery.md#recovering-after-a-crash), and its open
request is counted as `unmetered`.

## Adding it up

`totals` on the store adds up a run, a conversation, an agent or an [experiment](./evals.md). A
run's total includes the runs it started, such as a summary. Pass `includeSubRuns: false` to leave
those out. A summary doesn't name an agent, so it isn't in an agent's total.

Each row has a time and all its ids, so any other question, such as cost per customer per week, is a
query on your own database.

The reasons are in records [0039](./decisions/0039-cost-is-derived-from-tokens.md) and
[0042](./decisions/0042-the-host-owns-retention-and-rollups.md).

## Open issues

- Time to first token of the last attempt ([#85](https://github.com/rrharvey/whorl/issues/85))
