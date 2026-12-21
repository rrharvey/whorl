# 0067. Images and files reach the model as bytes from the log

**Status:** accepted. Drafted on 2026-12-21 for
[#112](https://github.com/rrharvey/whorl/issues/112) and
[#142](https://github.com/rrharvey/whorl/issues/142), approved the same day.

## Context

A user cannot show the model a photo or a PDF, and a tool cannot show it a chart. The
log can already hold binary content as a blob `ref`, but the render pass turns content
into text only, so nothing else reaches a provider. MCP images arrive as a note such as
`[image/png left out]`. The three providers take media in different shapes:

| Provider         | User image       | User PDF         | Media in a tool result        |
| ---------------- | ---------------- | ---------------- | ----------------------------- |
| Anthropic        | `image` block    | `document` block | inside `tool_result`          |
| OpenAI Responses | `input_image`    | `input_file`     | inside `function_call_output` |
| Chat Completions | `image_url` part | `file` part      | not taken: tool text only     |

Limits differ by platform as well as provider. Anthropic allows 10 MB an image on its
own API and 5 MB on Bedrock.

## Decision

- **What goes in.** A message takes files beside its text: `chat.send(text, { files })`,
  and `files` on the client protocol's message and branch requests. Each file is stored
  as a blob and becomes a `ref` part tagged `user-content`. `ContentPart` gains an
  optional `name`, because OpenAI needs a filename for a file.
- **How a client uploads.** `POST /conversations/{id}/blobs` takes the raw bytes and
  answers with the part, which the message then names. `GET` on the same path serves a
  blob to a client whose tags allow it. The host sets `uploads.maxBytes` (default 20 MB)
  and `uploads.mediaTypes` (default: PNG, JPEG, GIF, WebP, PDF and `text/*`).
- **How it is rendered.** Before the decide pass, the run reads every blob on the path.
  `text/*` renders as text. Anything else becomes a new `media` rendered part holding the
  media type, name, size and base64 bytes, and each renderer writes its provider's shape.
  The policy and renderer versions stay, because every step they built before builds the
  same bytes.
- **How it is counted.** The budget counts a media part by a stand-in weight, never by
  its base64: an image as 1,600 tokens, any other file a tenth of its size and never
  less than an image.
- **What Whorl checks.** A renderer refuses a media type its provider cannot take, with
  `unsupported-media`, before any call. Size and count limits are left to the provider's
  error, as with other settings a model rejects, because they vary by platform and model.
- **Tool results (#142).** `ToolResult` gains `files` beside `content`, stored as blobs
  tagged `tool-io`, and MCP image and resource blocks map onto them. Anthropic and
  Responses send them inside the result. Chat Completions sends a user message right after
  the tool messages, opening with fixed text that names the call.
- **What the dev tools show.** The request view replaces each base64 string with a marker
  naming type, size and hash, plus a thumbnail. Copying the request gives the exact bytes.

## How it is tested

Each PR proves its part with automated tests, so no one has to check media by hand.

- **Exact request bytes.** Each renderer gets snapshot tests for an image, a PDF, a text
  file, a file in a tool result and a refused type. The Chat Completions tests cover the
  user message that carries a tool's files.
- **Rebuild.** A conversation with an image and a tool's PDF is rebuilt from the log on
  the memory and SQLite drivers, and the rebuilt request hash must match.
- **Upload and fetch.** Host tests cover the size cap, a refused type, a client whose
  tags hide a blob, and a message naming a blob from another conversation.
- **Real providers.** The live tests for Anthropic, Responses and Chat Completions each
  send a generated PNG with a word drawn in it and a small PDF, and pass only when the
  reply names the word. The same check runs with the image returned by a tool. Each PR
  lists its live test results.
- **Dev tools.** Component tests cover the attach button, the markers and the
  thumbnails, and a Playwright run sends an image through the dev tools chat.

## Consequences

- Every request can be rebuilt and checked from the log alone, as today.
- The bytes are resent on every step, so long conversations with many images send large
  requests. Prompt caching still saves the tokens.
- A host can serve a client the files in a conversation without a second store.

## Options rejected

- **Sending a URL for the provider to fetch.** The content behind a URL can change, so
  a rebuilt request would no longer prove what the model saw.
- **Provider file IDs (upload once, reference after).** IDs live at one provider, expire,
  and belong to one account, so a rebuild or a switch of provider breaks. A later option
  can add them as a cache in front of the bytes.
- **Base64 inside the message JSON.** It inflates the body by a third, and a large file
  makes one slow request with no progress.
- **Whorl enforcing provider size limits.** It would need a table per platform and model
  that goes stale.
- **Audio now.** Only Chat Completions takes it as input today. It can follow the same
  path later.
