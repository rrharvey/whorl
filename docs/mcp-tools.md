# Tools from an MCP server

<!-- covers: packages/whorl/src/mcp/** -->

Many services, from weather to databases, already offer tools for AI agents through a standard
called the Model Context Protocol, or MCP. If a service you use has an MCP server, you can give its
tools to your agent without writing any of them yourself.

You do it in two steps:

1. **Save the server's list of tools** to a file with `listMcpTools`, and commit the file.
2. **Turn the saved list into tools** with `mcpTools`, and add them to your agent.

The saved file is there for a reason. The server can change its tools whenever it likes, and a
changed tool changes how your agent behaves. With a saved list, that happens only when you decide to
update it, and you can see the change in the diff. `compareMcpTools` tells you when the server and
your file differ.

You connect to the server yourself, with the official MCP library, so signing in works the way that
library does it.

Each tool gets the server's name in front, so `get_forecast` on a server you call `weather` becomes
`weather__get_forecast`. And until you say otherwise, Whorl treats every MCP tool as one that might
change something.

## Save the list

```ts partial
import { Client } from '@modelcontextprotocol/client'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { writeFile } from 'node:fs/promises'
import { listMcpTools } from '@rharvey/whorl/mcp'

const client = new Client({ name: 'weather-agent', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL('https://weather.example.com/mcp')))

// Run this once, and again when you want the server's new tools.
await writeFile('mcp/weather.json', JSON.stringify(await listMcpTools(client), null, 2))
```

## Give the tools to an agent

<!-- docs-check setup
import { defineAgent } from '@rharvey/whorl'
import type { McpClient, McpToolList } from '@rharvey/whorl/mcp'
declare const client: McpClient
declare const savedList: McpToolList
-->

```ts
import { compareMcpTools, listMcpTools, mcpTools } from '@rharvey/whorl/mcp'

const changes = compareMcpTools(savedList, await listMcpTools(client))
if (changes.length > 0) console.warn('the weather server changed its tools', changes)

const forecaster = defineAgent({
  name: 'forecaster',
  model: 'your-model',
  systemPrompt: 'Answer questions about the weather.',
  tools: mcpTools(savedList, {
    server: 'weather',
    client,
    readOnly: ['get_forecast'], // tools that only look things up
  }),
})
```

**List the tools that only read in `readOnly`.** Whorl is careful with the rest: it saves a record
before each call and won't repeat one that a crash cut off. A server can claim a tool is read-only,
and Whorl ignores that unless you set `trustReadOnlyHint: true`. Do that only for a server you run
or trust.

A name that won't work, such as one longer than 64 characters with the server's name in front,
throws an error when your program starts.

## What the model gets back

- **Text** goes to the model as it is.
- **Images and PDFs** go as [files](./images-and-files.md).
- **Anything else,** such as audio, becomes a note like `[audio/wav left out]`.
- **An error** is passed on so the model can react. A call that takes more than 60 seconds counts as
  one. Change that with `timeoutMs`.

If a server has many tools, a [skill](./skills.md#keeping-tools-back) can keep them out of the way
until they are needed. Use their full names there.

In an [eval](./evals.md), no tool really runs, so leave out `client` and build the tools from the
saved list alone.

## Open issues

- Let the model find tools on demand ([#140](https://github.com/rrharvey/whorl/issues/140))
- Resources, prompts and requests for input ([#143](https://github.com/rrharvey/whorl/issues/143))
