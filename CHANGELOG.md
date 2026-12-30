# Changelog

Each release of the Whorl packages, newest first. All the packages share one version. The
GitHub release for each version shows these notes, then the pull requests it includes.

## 0.7.2

Most hosts need no code changes, and stored conversations and host records read as before. A
`^0.7.0` range picks this version up by itself.

One kind of TypeScript code may need a small change. A hand-written stand-in for the `item` that
`recorder.record` hands your function, such as one in a test, must add the six new calls listed
below.

**See the model calls your tools make.** A tool that calls a model of its own can now record what
it asked and what came back. Open that outside call in `whorl-dev` and you get a Request and a
Response section, laid out like a model call Whorl made: the system text, each message, the tool
names, the settings and why the model stopped. It looks the same whichever provider answered.

- Inside `recorder.record`, call `item.modelRequest` and `item.modelResponse`. Call
  `item.modelAttempt` for each attempt you send again and `item.modelFailure` when the call fails
  for good.
- You don't have to build the request by hand. `readMessagesRequest` and `readMessagesResponse`
  in `@rharvey/whorl-anthropic` turn a Messages API body into what a record holds.
  `@rharvey/whorl-openai` has the same pair for the Responses API and for Chat Completions.
- If you keep the provider's bodies in a table of your own, store nothing new. Run them through
  those readers in your `hostRecords` function and set the record's `modelCall`.
- Any other outside call, such as a paid search, can keep what it was given and what it answered
  with `item.input` and `item.output`. Each gets its own section in the dev tools.

The recorder keeps text only when you create it with `keepPayloads: true`, because a request or an
error message can quote a user. It always keeps the stop reason, status codes and retry timing, so
you can still see that a call was cut off or sent twice. The dev tools say plainly that your code
wrote the request down, because Whorl did not send it and cannot check it.

[Recording a model call](https://github.com/rrharvey/whorl/blob/main/docs/host-records.md#recording-a-model-call)
has an example, and `examples/recorded-tool` shows the new sections with no API key.

## 0.7.1

Most hosts need no code changes, and stored conversations read as before. A `^0.7.0` range picks
this version up by itself.

One kind of TypeScript code may need a small change. A hand-written stand-in for the browser
client or for what `useConversation` returns, such as one in a test, must add
`listSkills: async () => []`.

**Let your users call a skill.** Until now only the model could load one. Set `calledBy` on a skill
to `'person'` or `'both'`, and a user can call it with a message, like a slash command in a chat
app. The model is never told about a `'person'` skill until someone calls it, which suits a task a
person should choose to start, such as closing an account. A skill with no `calledBy` is still for
the model alone, so your users see nothing new until you choose it.

- `sendMessage('Is Saturday safe?', { skill: 'storm-safety' })` calls a skill, and the message's
  text is its arguments. `send` on the server takes the same option.
- `listSkills()` gives your page the skills the user may call, to show in a menu.
- `parseSkillCall` reads a typed `/storm-safety Is Saturday safe?` into the skill and its arguments.
- In `whorl-dev`, type `/` in the message box to see the skills.

[Letting a person call a skill](https://github.com/rrharvey/whorl/blob/main/docs/skills.md#letting-a-person-call-a-skill)
has an example.

Fixed:

- In an agent with skills, a user could type a `<skill>` tag that reached the model looking like
  your own instructions. Whorl now escapes it. The default policy's version goes from 8 to 9 for
  this, which you see only if you compare the version recorded on each request.

## 0.7.0

Most hosts need no code changes, and stored conversations read as before. If your
`package.json` asks for `^0.6.0`, change the range, because it does not accept 0.7.

Three kinds of TypeScript code may need a small change:

- Code that builds a `ToolContext`, `ProposalHookContext` or `GuardrailInput` by hand, such as a
  test of a tool, a hook or a reply check, must add `progress: () => {}`.
- Code that calls a resolver's `resolve` itself must pass a third argument,
  `{ progress: () => {} }`. The resolvers you wrote work unchanged.
- A `sink` that reads `event.payload.text` must check `event.type` first, because a sink now
  also receives `run.progress` events.

**Show the user what your agent is doing.** A slow tool can call
`progress({ label: 'Reading 8 notes' })` while it works, and the page shows it right away. Hooks,
reply checks and resolvers can do the same. The page reads a tool's latest one from `progress` on
its call in `pendingToolCalls`, and the latest from anything else from `activeRun.progress`.

Progress goes to everyone who can open the conversation, exactly as your code wrote it, so leave
out anything private. It is never saved, and the model never sees it. One report can hold up to
4,096 bytes of JSON.
[Show what your agent is doing](https://github.com/rrharvey/whorl/blob/main/docs/react.md#show-what-your-agent-is-doing)
has an example.

If you use `deltaSink`, your diagnostics now also report progress, by size and never content.

Fixed:

- The browser client could lose live updates sent right after a message, while it switched to a
  new connection. It now reads the old connection until the new one has caught up.

## 0.6.1

Your code and config need no changes, and stored conversations read as before.

**Choose a new conversation's agent by who is calling.** A host that serves several agents can
set `agentForNewConversation`, such as to try a new version on a few accounts. The browser does
not need to know which agent it gets. The choice applies only when a conversation's first message
names no agent, and conversations that have started keep the agent they have.
[Serving several agents](https://github.com/rrharvey/whorl/blob/main/docs/serving-several-agents.md#choosing-by-who-is-calling)
shows how.

**Take turns between your app and the dev tools.** You can now send a message from either one in
the same conversation, as long as you wait for each answer to finish. Before, your app's server
refused every message in a conversation after the dev tools wrote to it.

Fixed:

- A run waiting for an approval or a tool result could hang when it was answered after another
  process had opened its conversation. It now carries on, and an approved call still runs once.
- The dev tools and `whorl health` called a run stalled while the model was still answering. They
  now wait two minutes, and the warning goes away when the run moves again.

If you call `resumeTurn` yourself, it now throws `StaleEpochError` before it records the answer
when another process has taken the conversation over. The run stays paused, so open the
conversation again and resume once more.

## 0.6.0

Your code and config need no changes, and stored conversations read as before. If your
`package.json` asks for `^0.5.0`, change the range, because it does not accept 0.6.

**An inspector you can follow without opening anything.** Each closed row now says what
happened, such as "asked for get_order", and starts with what it is: a model call, a tool, a
check, or an outside call your tool's own code made.

- A tool opens to its arguments and its result, one line each. JSON is laid out to read, and
  **exact** shows the text as it was recorded. A request's body is still exactly what was sent.
- An open run ends with three lines: who and when, time, and cost.
- An orange warning marks a request that does not match its record, or one where messages were
  left out.
- The chat shows one line per tool call and per run. Click one to jump to its row.
- The rows "before request", "context check", "scores" and "changes to requests" are gone.
  `whorl runs score` and `whorl runs verify` still print scores and the check of each request.

**An Events view that shows only the record.** Every event is listed in order, under its run and
step, with a few words on what happened. Filters now hide the other rows, where before they
dimmed them. "Shape" is now "branches", "trouble" is now "problems", and the "wide" switch is
gone.

**New colors.** The dev tools are now plain gray, with green and yellow only as accents.

**Your app beside the dev tools.** Use your own app and watch each message, model call and tool
call appear in the dev tools next to it. A new guide,
[Watch your app in the dev tools](https://github.com/rrharvey/whorl/blob/main/docs/devtools-beside-your-app.md),
shows how, and the web-host example starts both with one command. Send messages to your app's
conversations only from the app for now, because of
[#200](https://github.com/rrharvey/whorl/issues/200).

Fixed:

- Two programs that opened the same SQLite file could fail with "database is locked".
  `SqliteDriver` now waits up to five seconds for its turn.
- A conversation that another program started, or the first tenant in an empty database, did not
  appear in the dev tools until you reloaded the page.

The docs are shorter and rewritten for newcomers, starting with five short pages that build one
agent.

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
