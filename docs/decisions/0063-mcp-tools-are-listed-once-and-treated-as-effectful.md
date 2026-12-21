# 0063. MCP tools are listed once, and run as effectful until the host says otherwise

**Status:** accepted. Recorded on 2026-12-21 for
[#107](https://github.com/rrharvey/whorl/issues/107), when `@rharvey/whorl/mcp` was added.

## Context

An agent should be able to use the tools an MCP server offers. Four things make this
harder than wrapping a function. The server lists its tools at run time, while
`defineAgent` takes a fixed list. The server can change that list between turns, which
would make a rebuilt or replayed request differ from the one the model saw. The server's
hints about which tools are read-only are not checked by anyone. And a replay must work
with no server running, because no tool runs during a replay.

## Decision

A new entry, `@rharvey/whorl/mcp`, in the core package.

- **Two steps.** `listMcpTools(client)` returns the server's tools as plain JSON a host
  can save to a file. `mcpTools(list, { server, client })` turns a list into handlers for
  `defineAgent`'s `tools`. The host builds and connects the client, so transport and
  sign-in stay the host's.
- **The list is fixed for the life of the process.** A host that commits the saved list
  gets the same requests in every run, rebuild and replay. `compareMcpTools` reports
  where the live server differs from the saved list.
- **`schemaVersion` is a hash** of each tool's description and schema, so a changed tool
  shows up in the context record without anyone bumping a number.
- **Names carry the server, joined by `__`.** `get_forecast` on server `weather` becomes
  `weather__get_forecast`. Providers accept only letters, digits, `_` and `-`, so a colon
  is out. A server name with `__` inside or `_` at the end throws, so a name always splits
  back into its server and tool.
- **Every MCP tool is effectful, and never retried blind.** A host marks tools read-only
  by name. The server's own `readOnlyHint` is ignored unless the host opts in.
- **Results are text.** Text parts are joined, and other parts become a one-line note
  naming what was left out. A server error, a timeout or a request for user input becomes
  an error result the model reads.

## Consequences

- A replay or eval needs only the saved list, never the server.
- Approval and guardrails treat MCP tools like any effectful tool.
- A skill can hold a server's tools back until it loads, as with any tool. Finding tools
  on demand is [#140](https://github.com/rrharvey/whorl/issues/140).
- Whorl types the two client calls it makes, so it depends on no MCP package, and any
  client with `listTools` and `callTool` works.
- Images wait for [#142](https://github.com/rrharvey/whorl/issues/142), and resources,
  prompts and requests for input for [#143](https://github.com/rrharvey/whorl/issues/143).

## Options rejected

- **A separate `whorl-mcp` package on the official client.** Whorl calls two methods,
  and the client's types cover them. A package is for code that needs an outside library
  ([0055](./0055-whorl-ships-as-six-packages.md)), and this code needs none.
- **Listing the server's tools before every turn.** Requests would change under a
  conversation, and replays would need a live server.
- **Trusting the server's hints.** A wrong `readOnlyHint` would let a tool that sends
  mail run twice after a crash.
- **Whorl owning the connection from a URL.** Every host's sign-in differs, and the SDK
  already handles it.
