# @rharvey/whorl/metrics/advanced

The advanced exports that go with `@rharvey/whorl/metrics`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Interfaces

### MetricsFoldOptions

**`Advanced`**

Settings for `createMetricsFold`.

#### Properties

##### estimateUsage?

```ts
readonly estimateUsage?: (input) => NormalizedUsage | undefined;
```

Fills in usage a provider did not report, on an interrupted response.

There is no default, on purpose. Tokens per delta vary by provider, by
model, and by whether reasoning was on, so a built-in guess would misbill
quietly — the same argument that keeps prices out of this package. Whatever
an estimator returns is marked `estimated` and never passed off as reported.

###### Parameters

###### input

[`UsageEstimateInput`](../metrics.md#usageestimateinput)

###### Returns

[`NormalizedUsage`](../run.md#normalizedusage) \| `undefined`

##### maxRewind?

```ts
readonly maxRewind?: number;
```

How far back a restart may re-read to rebuild a span it was part-way
through. Defaults to the start of the stream, which is where a run's own
span begins. A host with enormous runs can cap it; a span whose opening
falls outside the cap is reported absent rather than guessed.

##### prices?

```ts
readonly prices?: PriceSheet;
```

No sheet means every figure reads `unpriced`. Tokens and timings land regardless.

##### reader

```ts
readonly reader: string;
```

***

### TokenSums

**`Advanced`**

The four token counts, summed. Used wherever a report totals tokens.

#### Properties

##### cacheReadTokens

```ts
readonly cacheReadTokens: number;
```

##### cacheWriteTokens

```ts
readonly cacheWriteTokens: number;
```

##### inputTokens

```ts
readonly inputTokens: number;
```

##### outputTokens

```ts
readonly outputTokens: number;
```

## Variables

### DEFAULT\_METRICS\_READER

```ts
const DEFAULT_METRICS_READER: "metrics" = 'metrics';
```

**`Advanced`**

The reader name the metrics reader saves its position under, unless given another.

## Functions

### createMetricsFold()

```ts
function createMetricsFold(start, options): Promise<StreamFold<MetricsRecord>>;
```

**`Advanced`**

Builds the fold for one stream.

Conversation streams get a stateless one. Metrics reads exactly one thing off
a conversation stream — `tool.call.expired`, which states `waitedMs` and
`timeoutMs` and needs no join — so there is nothing to rewind for.

#### Parameters

##### start

[`StreamStart`](../log/advanced.md#streamstart)

##### options

[`MetricsFoldOptions`](#metricsfoldoptions)

#### Returns

`Promise`\<[`StreamFold`](../log/advanced.md#streamfold)\<[`MetricsRecord`](../metrics.md#metricsrecord)\>\>

***

### totalUp()

```ts
function totalUp(records, query?): MetricsTotals;
```

**`Advanced`**

Adds up whichever rows the query selects. Exported so a host store can reuse it.

#### Parameters

##### records

readonly [`MetricsRecord`](../metrics.md#metricsrecord)[]

##### query?

[`TotalsQuery`](../metrics.md#totalsquery) = `{}`

#### Returns

[`MetricsTotals`](../metrics.md#metricstotals)
