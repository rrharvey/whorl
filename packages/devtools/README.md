# @rharvey/whorl-devtools

The `whorl-dev` command for [Whorl](https://www.npmjs.com/package/@rharvey/whorl): it runs
your agent on your machine with a SQLite database and a web UI. Chat with the agent, and
beside each message see the exact request the model received, its tokens, cost and timing,
and every tool call.

```sh
pnpm add -D @rharvey/whorl-devtools
pnpm exec whorl-dev
```

`whorl-dev` loads the agent from `whorl.config.ts` and prints the address to open,
`http://127.0.0.1:4319` by default. It then prints a line for each turn, model call and tool
call, with its time and tokens, and says why when one fails. `--quiet` keeps only the
problems. [Start here](https://github.com/rrharvey/whorl/blob/main/docs/start-here.md) shows a first config,
[the dev tools page](https://github.com/rrharvey/whorl/blob/main/docs/devtools.md) covers the commands and the UI, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-devtools.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
