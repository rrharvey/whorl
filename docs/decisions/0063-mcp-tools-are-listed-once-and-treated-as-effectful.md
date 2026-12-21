# 0063. MCP tools are listed once, and run as effectful tools until the host says otherwise

**Status:** proposed. Drafted on 2026-12-21 for
[#107](https://github.com/rrharvey/whorl/issues/107), to be reviewed before any code.

## Context

An agent should be able to use the tools an MCP server offers. Four things make this
harder than wrapping a function. The server lists its tools at run time, while
`defineAgent` takes a fixed list. The server can change that list between turns, which
would make a rebuilt or replayed request differ from the one the model saw. The server's
hints about which tools are read-only are not checked by anyone. And a replay must work
with no server running, because no tool runs during a replay.

## Decision

A new package, `@rharvey/whorl-mcp`, on the official `@modelcontextprotocol/client`.

- **Two steps.** `listMcpTools(client)` returns the server's tools as plain JSON a host
  can save to a file. `mcpTools(list, { server, client })` turns a list into handlers for
  `defineAgent`'s `tools`. The host builds and connects the client, so transport and
  sign-in stay the host's.
- **The list is fixed for the life of the process.** A host that commits the saved list
  gets the same requests in every run, rebuild and replay. Given a client too,
  `mcpTools` reports where the live server differs from the saved list.
- **`schemaVersion` is a hash** of each tool's description and schema, so a changed tool
  shows up in the context record without anyone bumping a number.
- **Names carry the server.** `get_forecast` on server `weather` becomes
  `weather_get_forecast`, and a clash or a name a provider refuses throws at startup.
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
- Images, resources, prompts and live list changes wait for follow-up issues.
- Whorl gains a seventh package, under the rule in
  [0055](./0055-whorl-ships-as-six-packages.md): it brings an outside library.

## Options rejected

- **Listing the server's tools before every turn.** Requests would change under a
  conversation, and replays would need a live server.
- **Trusting the server's hints.** A wrong `readOnlyHint` would let a tool that sends
  mail run twice after a crash.
- **Whorl owning the connection from a URL.** Every host's sign-in differs, and the SDK
  already handles it.
