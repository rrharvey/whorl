# @rrharvey/whorl-browser API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-browser.md) has the full comments.

- interface `ActiveRun`: The run currently answering in a conversation, as the browser client sees it.
- function `applyClientEventToTree(tree: ConversationTree, event: ClientEvent): ConversationTree`: Folds one `ClientEvent` into the tree, returning the tree it produces.
- interface `BranchPoint`: Where a branch started, and why: an edit, regenerate, retry or fork.
- interface `CancelResult`: Whether a cancel request reached a running run.
- interface `ClientState`: Everything the browser client knows about one conversation at a moment: the connection, the messages, and the active run.
- interface `ConversationClient`: A browser-side handle on one conversation.
- interface `ConversationClientOptions`: Settings for createConversationClient.
- class `ConversationDeletedError`: `POST /conversations/:id/messages` — `410 {error: 'deleted'}`.
- interface `ConversationTree`: The conversation as the client sees it: every message node, how they connect, and the current head.
- function `createConversationClient(options: ConversationClientOptions): ConversationClient`: Connects to one conversation on a Whorl HTTP host and returns a client that keeps its state current.
- function `currentPath(tree: ConversationTree): readonly ClientMessageNode[]`: The path down to the head — the primary view most consumers want.
- interface `DeltaProgress`: The text streamed so far for one answer, before its durable event arrives.
- const `EMPTY_TREE: ConversationTree`: The tree of a conversation with no messages.
- class `NoSuchRunError`: `GET /runs/:id` — `404 {error: 'no-such-run'}`.
- class `OtherAgentError`: `409 {error: 'other-agent', agent}`: the conversation belongs to an agent other than the one this message named, or one this host does not serve.
- function `pathTo(tree: ConversationTree, node: NodeId | undefined): readonly ClientMessageNode[]`: The messages from a root down to `node`, oldest first.
- interface `ReconciledState`: What the client shows ahead of the log: streamed text and tool calls still in flight.
- type `RequestHeaders`: Headers sent on every request, the event stream included.
- class `RunNotRunningError`: `POST /runs/:id/cancel` — `404 {error: 'not-running'}`.
- class `StaleHeadConflict`: `POST /conversations/:id/messages` — `409 {error: 'stale-head', actualHead}`.
- interface `ToolCallProgress`: Where one tool call stands, as far as the client has seen.
- type `ToolCallStatus`: The last thing that happened to a tool call.
- class `UnsupportedProtocolError`: Any route — `406 {error: 'unsupported-protocol', supported}`.
- class `WhorlHttpError`: Thrown for any non-2xx response this file doesn't have a specific type for.
