# Changelog

Each release of the Whorl packages, newest first. All the packages share one version. The
GitHub release for each version shows these notes, then the pull requests it includes.

## 0.5.1

Your code and config need no changes, and stored conversations read as before.

Fixed:

- An experiment's spend ceiling could be checked before all the spend was in. After each
  trial, the runner now also waits for the usage of every run beneath it, such as one your own
  code starts under a trial. An experiment with such runs can now reach its ceiling sooner. It
  stops with `ceiling-unenforceable` if it cannot read one of them.

The docs now show how a tool can record its own outside calls, such as a paid search, with
`createHostRecorder`, and how to check that the log matches what the model was sent.

## 0.5.0

Your code and config need no changes, and stored conversations read as before.

**Several agents in one `whorl-dev`.** Build the config with `agentsServeConfig` and a map of
agents, the same map `createHttpHost` takes. They share one database.

- You pick the agent when you start a conversation, and the first message ties the
  conversation to it. The list, the header and the message box name the agent, and you can
  list one agent's conversations, on screen or with `whorl conversations list --agent`.
- Replays, resumed runs and the inspector's exact request use the agent that made the run.
- `replayRun` takes `agent`, to tie the copied conversation to a named agent.

Two things look different after you upgrade:

- With one agent that has a name, `whorl-dev` now ties new conversations to that name. If you
  rename the agent later, you can read those conversations but not continue them until the old
  name is back in the config.
- An experiment's total now includes the runs beneath each run that names it, such as
  summaries, so a total can go up. Pass `includeSubRuns: false` to leave them out.

Fixed:

- An experiment's total missed what summaries and other sub-runs spent.
- `whorl-dev` saved a message sent to another agent's conversation and then failed the run. It
  now refuses the message and says which agent the conversation belongs to.

## 0.4.0

**Breaking:** a diagnostics trace record now carries only an error's code, because an error
message can quote a reply or whatever a tool wrote. Set `revealErrorMessages: true` on
`createDiagnosticsReader` to send messages again. `FailureDetail.message` is now optional.

These also look different after you upgrade. Stored conversations read as before.

- `sampling` is now `modelSettings`.
- The browser now receives the arguments of client-side tools and of tools with
  `needsApproval`, which 0.3 hid. Set `showArguments: false` on a tool to keep them hidden.
- An agent with no `systemPromptVersion` is labeled with a hash of its prompt, where 0.3 wrote
  `agent@1`. Old records keep their label.
- `whorl-dev` prints several lines at startup, so a script that read the old single line needs
  a change.

New packages:

- **React.** `@rharvey/whorl-react` has `useConversation` for a chat page and
  `useConversationList` for the list of past conversations beside it.
- **OpenTelemetry.** `@rharvey/whorl-opentelemetry` sends each turn, model call and tool call
  to a tracing service. Conversation text stays out.

New in the other packages:

- **Conversation history and access.** The HTTP host lists a user's past conversations, and
  `canAccess` on `createHttpHost` decides who may open each one. Without it, users who share a
  tenant can still open each other's conversations if they have the id.
- **Approvals in the browser.** A waiting call survives a dropped connection, and Stop works
  while a run waits. `cancelActiveRun` answers `ok: false` when the run could not be stopped.
- **Provider options.** `modelSettings.providerOptions` sends settings only one provider has.
  `Effort` gains `minimal`.
- **Labels from content.** Prompts, skills and price sheets take their version from their
  content when you leave it out. `whorl-dev` warns when a hook, resolver, guardrail or
  hand-labeled prompt changed under the same version.
- **Metrics and audit on the HTTP host.** Pass `projections` to `createHttpHost` and it runs
  them for you.
- **A line per turn in `whorl-dev`.** It prints each turn, model call and tool call with its
  time, tokens and cost. `--quiet` keeps only problems. It also fails a turn whose
  `stepSettings` or resolver gives two different answers to the same question.
- **Dev tools.** New colors, Approve and Decline buttons for a waiting run, and time spent
  waiting for a person no longer counts as active time.

Fixed:

- A tool that returns a plain object sent the model the word "undefined". The model now reads
  the object as JSON, and a tool that returns nothing no longer ends the turn with an error.
- A tenant whose id contains a colon could reach another tenant's open conversation.
- Text no longer shows through the highlighted row in the inspector, and the outline around a
  selected reply is no longer cut off.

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
