# Changelog

Each release of the Whorl packages, newest first. All seven packages share one version. The
GitHub release for each version shows these notes, then the pull requests it includes.

## 0.3.1

Nothing breaks and no behavior changes. A host that keeps its own view of the log can now
build it on the published packages:

- **Your own projection.** `@rharvey/whorl/log/advanced` exports `createProjection`, with
  `endsRun` in `run/advanced` and `decodeEvent` in `events/advanced`.
- **Runs in code.** `@rharvey/whorl-devtools/advanced` exports `listRuns` and `runTrace`.
- **The metrics reader's name.** `@rharvey/whorl/metrics/advanced` exports
  `DEFAULT_METRICS_READER`, for the register a deletion waits on.

## 0.3.0

**Breaking:** `recoverRuns` replaces `recoverAbandonedRequests`. Call it for a conversation
at start-up. It ends every run a crash left open, and with `carryOn` it can carry the
conversation's active run on instead.

- **Approval before a tool call runs.** Set `needsApproval` on a tool, and the run pauses
  until a person approves or declines the call. Answer with `decision` on `resumeTurn`,
  `POST /runs/:id/tool-decision`, or `decideToolCall` in the browser client. When a run
  resumes, the rest of the paused step's calls now run too, for client-side tools as well.
- **Structured replies.** `replySchema` makes a step's reply JSON of a set shape, checked
  before anyone sees it. `TurnSucceeded.reply` holds the parsed value.
- **MCP tools.** The new `@rharvey/whorl/mcp` entry turns an MCP server's tools into Whorl
  tools, from a list you save once and check for drift at start-up.
- **Chat Completions.** `chatCompletionsProvider()` in `@rharvey/whorl-openai` reaches
  OpenAI-style hosts such as Ollama, vLLM, Groq, OpenRouter and DeepSeek.
- **Images and files.** A message can carry images and files, and a tool can return them in
  `ToolResult.files`. The HTTP host takes uploads, and the dev tools have an attach button.
- **Time limits.** `turnTimeoutMs`, `modelCallTimeoutMs` and `toolTimeoutMs`, plus a
  tool's own `timeoutMs`.
- **Provider conformance kit.** `@rharvey/whorl-testing/providers` checks a provider
  against recorded responses, and a new guide covers writing one.

## 0.2.0

**Breaking:** the HTTP host is same-origin by default and sends no CORS headers, so a browser
refuses pages from another site. A host whose pages come from another origin sets the new
`allowedOrigins` option on `createHttpHost`: `'*'` for any origin without credentials, or a
list of origins that may send credentials.

Every package now has a README on its npm page.

## 0.1.0

The first public release, on npm under the `@rharvey` scope. It holds the agent loop, storage
on SQLite, memory or Postgres, HTTP hosting with a browser client, evals, the `whorl-dev`
command with its web UI, providers for Anthropic and OpenAI, and the conformance kits for
writing your own storage.

A turn result says how the turn ended in `status`: `completed`, `failed` or `suspended`.
