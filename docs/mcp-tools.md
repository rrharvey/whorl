# Tools from an MCP server

<!-- covers: packages/whorl/src/mcp/** -->

An MCP server offers tools over the Model Context Protocol, the open standard many
services use to expose tools to agents. `@rharvey/whorl/mcp` turns a server's tools into
ordinary Whorl tools, so a [host](./glossary.md#host) can hand an agent a weather service,
a notes app or a database without writing a handler for each tool.

The work happens in two steps. `listMcpTools` reads the server's tools once and returns
them as plain JSON, which the host saves to a file and commits. `mcpTools` builds tool
handlers from that saved list, and the agent's `tools` takes them like any other. Every
run, rebuild and [replay](./glossary.md#replay) then offers the model the same tools,
even after the server changes its own, because a request that changed under a
conversation could not be rebuilt or compared. `compareMcpTools` tells the host at
startup when the live server differs from the saved list.

Each tool's name gets the server's name in front, joined by `__`, so `get_forecast` on
the `weather` server reaches the model as `weather__get_forecast`. Every MCP tool is an
[effectful tool](./glossary.md#effectful-tool) until the host names it as read-only,
because nothing checks a server's own claim that a tool only reads. A tool's result
reaches the model as text, and its images and PDFs as files the model sees.

The host builds and connects the MCP client itself, with its own transport and sign-in.
Whorl calls only the client's `listTools` and `callTool`.

## Connect a server and save its tools

Install the official MCP client beside Whorl and connect it the way the server expects.
Whorl takes any object with `listTools` and `callTool`, and the official `Client` has both.

```ts partial
import { Client } from '@modelcontextprotocol/client'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { writeFile } from 'node:fs/promises'
import { listMcpTools } from '@rharvey/whorl/mcp'

const client = new Client({ name: 'weather-agent', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL('https://weather.example.com/mcp')))

// Run once, and again whenever you choose to take the server's new tools.
await writeFile('mcp/weather.json', JSON.stringify(await listMcpTools(client), null, 2))
```

The saved file is the agent's tool list for that server. Commit it, and review its diff
when you refresh it, the same as a change to a tool you wrote.

## Give the tools to an agent

<!-- docs-check setup
import { defineAgent } from '@rharvey/whorl'
import type { McpClient, McpToolList } from '@rharvey/whorl/mcp'
declare const client: McpClient
declare const savedList: McpToolList
-->

```ts
import { compareMcpTools, listMcpTools, mcpTools } from '@rharvey/whorl/mcp'

const drift = compareMcpTools(savedList, await listMcpTools(client))
if (drift.length > 0) {
  console.warn('the weather server changed its tools', drift)
}

const forecaster = defineAgent({
  name: 'forecaster',
  model: 'your-model',
  systemPrompt: 'Answer questions about the weather.',
  tools: mcpTools(savedList, {
    server: 'weather',
    client,
    readOnly: ['get_forecast'],
  }),
})
```

`mcpTools` throws at startup when a name will not work, so a mistake shows before the
first turn:

- The server name may hold letters, digits, `_` and `-`, with no `__` inside and no `_`
  at the end. That way a tool's name always splits back into its server and tool.
- The full name, such as `weather__get_forecast`, must fit in 64 characters, the limit
  providers set.
- `readOnly` and `evalSpecs` may only name tools the list has.

Each tool's `schemaVersion` is a hash of its description and schema. A refreshed list
that changed a tool shows a new version in the [context record](./glossary.md#context-record),
with nobody bumping a number by hand.

## Read-only and effectful tools

Every MCP tool is effectful unless the host lists it in `readOnly`. Whorl records an
effectful call's intent before it runs, and never retries one that a crash interrupted,
because it cannot tell whether the call reached the server. Naming the tools that only
read lets them skip that record.

An MCP server may mark a tool with `readOnlyHint`. Whorl ignores the hint unless the host
sets `trustReadOnlyHint: true`, because a wrong hint on a tool that sends mail would let
it run twice after a crash. Set it only for a server you run or trust.

## What the model sees from a call

- **Text blocks** are joined, one per line.
- **An image, or an embedded resource holding an image or a PDF,** reaches the model as a
  file inside the result ([`images-and-files.md`](./images-and-files.md#files-from-a-tool)).
  Only JPEG, PNG, GIF, WebP and PDF go through, because every provider takes those, so
  one server's file never fails a step on one provider and passes on another.
- **Audio and any other file** becomes a note such as `[audio/wav left out]`, so the
  model knows the tool sent more than it can see.
- **A link to a resource** becomes `[link: name uri]`, and an embedded resource with text
  gives its text.
- **Structured content** is sent as JSON when no block holds text.
- **A failure** reaches the model as an error result: a tool that reports an error, a
  server that refuses the call, a call that runs past `timeoutMs` (60 seconds by
  default), or a server that asks for more input, which an agent cannot give.

A cancelled run cancels the call on the server too, through the run's abort signal.

## Replays and evals

No tool runs during a replay, so a replay needs only the saved list. Build the tools
with `mcpTools(savedList, { server: 'weather' })` and leave `client` out. A call that does
reach a tool without a client fails with the code `mcp-not-connected`.

[Fixtures](./evals.md) match on the full name, such as `weather__get_forecast`. To tune how a
replay matches a tool's calls, pass `evalSpecs` keyed by the tool's name on the server. A
read-only tool takes a read-only spec and an effectful tool an effectful one, and
`mcpTools` throws on a mismatch.

## Hold a server's tools back

A [skill](./skills.md) can keep an MCP server's tools out of the request until the model
loads it. Name the full tool names in the skill's `tools`. This keeps a large server's
tools from crowding the request when most turns do not need them.

## Open issues

- [#140](https://github.com/rrharvey/whorl/issues/140): let the model find tools on demand.
- [#143](https://github.com/rrharvey/whorl/issues/143): resources, prompts and requests for input.
