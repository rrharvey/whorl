# Images and files

<!-- covers: packages/whorl/src/run/media.ts packages/whorl/src/agent/conversation.ts packages/anthropic/src/render.ts packages/openai/src/render.ts packages/openai/src/chat-render.ts packages/whorl/src/http/uploads.ts packages/whorl/src/tools/declaration.ts packages/whorl/src/mcp/tools.ts packages/devtools/ui/src/components/Composer.tsx -->

A user can send the model a photo, a PDF or a text file along with a message, and ask about it. A
tool can return images and files the same way, such as a chart it drew.

You pass the file's bytes and its type, and Whorl does the rest. It saves the file with the
conversation and sends it to the model in the form that service expects. A text file is sent as
text, so every model can read it.

The file stays in the conversation, so the user can ask about it again later. That has a cost. The
whole file is sent on **every** call to the model from then on, and you pay for it each time, though
caching makes repeats cheaper. Keep an eye on long conversations with many files.

Each model service takes only some types. Whorl refuses a type the service can't take before it
sends anything, with the error `unsupported-media`. How big a file may be is up to the service, and
its own error says when one is too big.

In `whorl-dev`, use the attach button beside the message box. The rest of this page covers sending
files from your code, from a browser and from a tool, then what each service takes.

## From your code

<!-- docs-check setup
import { defineAgent, startConversation } from '@rharvey/whorl'
import type { ModelProvider } from '@rharvey/whorl/run'
declare const provider: ModelProvider
declare const photo: Uint8Array
const agent = defineAgent({ model: 'any-model', systemPrompt: 'Describe what you are shown.' })
-->

```ts
const chat = await startConversation(agent, provider)
const reply = await chat.send('What is in this photo?', {
  files: [{ data: photo, mediaType: 'image/jpeg', name: 'garden.jpg' }],
})
```

Always give a `name`. The model uses it to tell files apart, and OpenAI needs one for anything that
isn't an image. To send only files, pass `''` as the text.

## From a browser

The page uploads the file first, then names it in the message:

<!-- docs-check setup
import { createConversationClient } from '@rharvey/whorl/browser'
declare const picked: File
-->

```ts
const client = createConversationClient({ baseUrl: '/whorl', conversationId: 'c1' })
const stored = await client.uploadFile({
  data: picked,
  mediaType: picked.type,
  name: picked.name,
})
await client.sendMessage('What is in this photo?', { files: [stored] })
```

`fetchFile(uri)` gets a file back to show it. Only someone who can see the message can fetch its
file.

The `uploads` option of `createHttpHost` sets what people may upload. The default is 20 files a
message, 20 MB each, as JPEG, PNG, GIF, WebP, PDF, plain text, Markdown, CSV or JSON. Add a type
only if every model you use can read it.

## Files from a tool

Return `files` beside `content`:

<!-- docs-check setup
import { tool } from '@rharvey/whorl'
declare function drawChart(): Uint8Array
-->

```ts
const chart = tool({
  name: 'rain_chart',
  description: 'A chart of the week ahead.',
  inputSchema: { type: 'object', properties: {} },
  run: () => ({
    content: 'Here is the week.',
    files: [{ data: drawChart(), mediaType: 'image/png', name: 'week.png' }],
  }),
})
```

Images from an [MCP server](./mcp-tools.md) work the same way. A
[tool that runs in the browser](./client-side-tools.md) can't return files.

## What each service takes

| Provider                               | Images                  | Other files                               |
| -------------------------------------- | ----------------------- | ----------------------------------------- |
| Anthropic                              | JPEG, PNG, GIF and WebP | PDF                                       |
| OpenAI                                 | JPEG, PNG, GIF and WebP | Anything. OpenAI says if it can't read it |
| Ollama, Groq and [others](./openai.md) | JPEG, PNG, GIF and WebP | PDF, if the host takes files at all       |

When Whorl works out
[whether a request fits](./customizing-the-prompt.md#when-the-request-gets-too-big), it counts an
image as about 1,600 tokens and any other file by its size. Both are rough.

The reasons are in
[record 0067](./decisions/0067-images-and-files-reach-the-model-as-bytes-from-the-log.md).
