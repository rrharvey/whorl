# A tool that records its outside calls

A weather tool calls three made-up outside services in one handler, and records each call
with the recorder from `@rrharvey/whorl-agent`. Each service bills a different way. The
embedding service bills per token, the forecast search bills per query, and the map
service states its own price. The run report in `whorl-dev` shows the three records under
the one tool call, priced and added into the run's total.

The model is scripted, so the example needs no API key. It asks the weather tool about
whatever place the message names, then repeats the tool's answer.

| File                  | What it holds                                                              |
| --------------------- | -------------------------------------------------------------------------- |
| `src/weather.ts`      | The tool, and its three `recorder.record` calls                            |
| `src/services.ts`     | The three outside services                                                 |
| `src/model.ts`        | The script `scriptedModel` from `@rrharvey/whorl-run/testing` answers with |
| `src/config.ts`       | The recorder, the price sheet and the agent `whorl-dev` runs               |
| `devtools.config.mjs` | What `whorl-dev --config` loads. It re-exports the built config.           |

## Running it

From the repository root:

```sh
pnpm build && pnpm --filter @rrharvey/whorl-devtools-ui build
node packages/devtools/dist/serve.js --config examples/recorded-tool/devtools.config.mjs
```

Open `http://127.0.0.1:4319`, start a conversation, and send the name of a place. The
database goes in `examples/recorded-tool/data/`, which git ignores. `whorl-dev` gives the
recorder its SQLite store in that file, so the records are still there after a restart.

To read one run's report, take the run id and conversation id from the web UI, stop
`whorl-dev`, and run:

```sh
node packages/devtools/dist/bin.js runs report <runId> --conversation <id> \
  --config examples/recorded-tool/devtools.config.mjs
```

The report lists three host records under the `weather` tool call. Its cost parts
`modelCalls`, `hostRecords`, `hostStated` and `subRuns` add up to the total. Take the
`forecast-query` meter out of the price sheet in `src/config.ts`, rebuild, and the search
record reads as unpriced, which turns the total into a floor.

[`docs/host-records.md`](../../docs/host-records.md) explains the recorder.
