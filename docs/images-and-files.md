# Images and files

<!-- covers: packages/whorl/src/run/media.ts packages/whorl/src/agent/conversation.ts packages/anthropic/src/render.ts packages/openai/src/render.ts packages/openai/src/chat-render.ts packages/whorl/src/http/uploads.ts packages/whorl/src/tools/declaration.ts packages/whorl/src/mcp/tools.ts packages/devtools/ui/src/components/Composer.tsx -->

A user can send the model a photo, a PDF or a text file along with a message, and the
model reads it the way it reads the message's text. A tool can return images and files
the same way. Read this page to send files from
your code, to learn what each provider takes, and to know what a file costs in requests
and budget.

You pass files to `send` beside the text. Whorl stores each file as a
[blob](./glossary.md#blob) in the [conversation](./glossary.md#conversation), and the
message holds a reference to it. Before every [step](./glossary.md#step), the run reads
the blobs back and sends their bytes in the request. A text file reaches the model as
text, inside a `<file>` tag that names it, so every provider can read it. Any other file
goes to the provider as a file, in the provider's own format.

Whorl sends the bytes on every step, and never a URL or a provider's file id. The
request can then be rebuilt from the [log](./glossary.md#log) alone, and the hash in the
[context record](./context-record.md) proves which files the model saw. The cost is a
larger request on every step of a conversation that holds many files.

Each renderer refuses a type its provider cannot take, and the step fails with
`unsupported-media` before any call goes out. Size limits are the provider's to
enforce, because they differ by platform and by model. A file the provider finds too
large fails the step with the provider's own error.

## Sending a file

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

- **`mediaType` decides how the file is sent.** `text/*` and JSON go as text. Everything
  else goes as a file.
- **Give a `name` where you have one.** The model can then tell two files apart, and
  OpenAI needs a file name for anything that is not an image.
- **A message may be files alone.** Pass `''` as the text to send only the files.
- **The file stays in the conversation.** Later steps and later turns send it again, so
  the model can still answer about it.

## Sending a file from a browser

A page sends a file in two requests. It uploads the bytes first, and then names the
stored file in the message. The upload is its own request so the message stays small
JSON, and a file the host refuses fails before the user's words are sent.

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

- **`uploadFile` stores the file in the conversation.** It sits in no message until a
  `sendMessage` names it, and a file never sent costs nothing on any step.
- **`fetchFile(uri)` reads a file back** by the `uri` on its content part, to show it.
  The host serves it only to a caller who can see the message that names it.
- **The wire format** is in [`client-protocol.md`](./client-protocol.md#files): a raw
  `POST /conversations/{id}/blobs` and a `files` list on the message.

## What an HTTP host takes

The `uploads` option of `createHttpHost` sets what a client may upload. The defaults keep
a public host from storing anything a model cannot read.

| Field        | Default                      |
| ------------ | ---------------------------- |
| `maxBytes`   | 20 MiB per file              |
| `mediaTypes` | `DEFAULT_UPLOAD_MEDIA_TYPES` |
| `maxFiles`   | 20 files per message         |

`DEFAULT_UPLOAD_MEDIA_TYPES` holds the four image types, PDF, plain text, Markdown, CSV
and JSON. A type outside the list gets `415 {"error":"unsupported-media"}`, and a file
over the size gets 413. Add a type only when every provider the host uses can take it.

## Files from a tool

A tool shows the model an image or a file by returning it in `files`, beside `content`.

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

- **Each file is stored as a blob tagged `tool-io`** and named by the `tool` message, so
  later steps send it again like a user's file.
- **Anthropic and Responses get the files inside the result**, after its text.
- **Chat Completions gets them in a user message** right after the tool messages, because
  a `tool` message holds text only. It opens with `Files returned by tool call <id>:`, so
  the model knows where they came from.
- **An MCP image** reaches the model the same way ([`mcp-tools.md`](./mcp-tools.md)).
- **A client-side tool cannot return files.** Its answer arrives as JSON over HTTP.

## What each provider takes

| Provider         | Images                  | Other files                  |
| ---------------- | ----------------------- | ---------------------------- |
| Anthropic        | JPEG, PNG, GIF and WebP | PDF                          |
| OpenAI Responses | JPEG, PNG, GIF and WebP | Any type, checked by the API |
| Chat Completions | JPEG, PNG, GIF and WebP | PDF                          |

- **Anthropic** gets an `image` block or a `document` block with a base64 source. A
  document carries the file name as its title.
- **OpenAI Responses** gets an `input_image` or an `input_file` holding a data URL. The
  API reads PDFs, Word files, spreadsheets, slides and more, and that list grows, so
  Whorl sends any file and the API says when it cannot read one.
- **Chat Completions** gets an `image_url` part or a `file` part holding a data URL. A
  host that copies OpenAI's format may take no images at all. It then refuses the
  request itself.

## What a file weighs

The [budget](./customizing-the-prompt.md#when-the-request-gets-too-big) counts a file by a stand-in
weight, never by its base64, because providers charge for what an image shows. An image
counts 6,400 bytes, about 1,600 tokens. Any other file counts a tenth of its size, and
never less than an image. Both figures are rough, and the provider counts the real
tokens.

## What the record and the dev tools show

- **The message's event holds a `ref` part** with the file's media type, size, hash and
  name. [`event-types.md`](./event-types.md#what-every-event-carries) covers the fields.
- **The context record states no bytes.** A rebuild reads each blob back and checks the
  hash over the whole request, files included.
- **The dev tools show each file as a part** naming its media type, size and name. An
  image is drawn, and any other file is a link that opens it.
- **The dev tools request view** shows long base64 as a marker with its size when laid
  out, so a photo does not bury the request. The exact bytes view holds every byte.
- **The dev tools composer has an attach button.** It uploads each file as soon as it is
  picked, so a refused type says so before you send.

[Record 0067](./decisions/0067-images-and-files-reach-the-model-as-bytes-from-the-log.md)
gives the reasons and the options that lost.
