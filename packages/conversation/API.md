# @rrharvey/whorl-conversation API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-conversation.md) has the full comments.

- interface `AgentConversationQuery`: Which conversations to list for one agent.
- interface `AppendMessageCommand`: The normal send: a message under the current head.
- function `applyEvent(tree: ConversationTree, event: DurableEvent): ConversationTree`: Folds one durable event into the tree, returning the tree it produces.
- function `applyRecords(tree: ConversationTree, records: readonly LogRecord[]): ConversationTree`: Folds a batch of records, skipping any this build cannot read.
- type `ApplyResult`: What a command answers with.
- const `BRANCH_CREATED: "branch.created"`: The `branch.created` event type.
- type `BranchCreated`: The `branch.created` event.
- interface `BranchCreatedPayload`: A fork was cut at `fromNodeId`.
- interface `BranchPoint`: Where a fork was cut, and why.
- type `BranchReason`: Why a branch was cut.
- interface `CommandContext`: Who is acting and under what trace.
- const `CONVERSATION_AGENT_BOUND: "conversation.agent.bound"`: The `conversation.agent.bound` event type.
- const `CONVERSATION_AGENT_BOUND_VERSION: 1`: Its own constant for the reason CONVERSATION_DELETION_MARKED_VERSION gives: the binding builds no node and moves no head.
- const `CONVERSATION_DELETION_MARKED: "conversation.deletion.marked"`: The `conversation.deletion.marked` event type.
- const `CONVERSATION_DELETION_MARKED_VERSION: 1`: Its own constant rather than a row in TREE_EVENT_VERSIONS, because that table is keyed by `TreeEventType` and this is not a tree event — it builds no node and moves no head.
- function `conversationAgent(driver: StorageDriver, scope: ConversationScope): Promise<string | undefined>`: The agent a conversation is bound to, read off seq 1 of its stream.
- type `ConversationAgentBound`: The `conversation.agent.bound` event.
- interface `ConversationAgentBoundPayload`: The conversation belongs to one named agent.
- class `ConversationDeletedError`: Thrown by ConversationWriter.recordEvent when the conversation has been deleted.
- type `ConversationDeletionMarked`: The `conversation.deletion.marked` event.
- interface `ConversationDeletionMarkedPayload`: A conversation was deleted.
- interface `ConversationTree`: The conversation as the log records it: every message node, how they connect, the head, and whether it is marked deleted.
- class `ConversationWriter`: The one writer for a conversation's own stream.
- interface `ConversationWriterOptions`: Settings for a ConversationWriter.
- interface `CreateBranchCommand`: A fork at an older node, plus the first message on it.
- function `currentPath(tree: ConversationTree): readonly MessageNode[]`: The path down to the head.
- type `DeletionReason`: Why a conversation was deleted: a person asked, a retention clock ran out, or an operator acted.
- function `destroyMarkedConversation(request: DestroyRequest): Promise<DestroyOutcome>`: Destroys a deleted conversation if every registered reader has caught up.
- type `DestroyOutcome`: Whether a destroy removed the conversation, and the reason when it did not.
- interface `DestroyRequest`: What destroying one marked conversation needs: the driver, the readers to wait for, and the conversation.
- function `dropSecretAtEmit(part: ContentPart, hashSecret: SecretHasher): ContentPart`: Drops a secret without tagging anything, for content going into an event whose shape this package cannot see into.
- const `EMPTY_TREE: ConversationTree`: The tree of a conversation with no events.
- function `findMarkedConversations(query: MarkedConversationQuery): Promise<readonly MarkedConversation[]>`: Every conversation in a tenant that is marked deleted and still stored, longest wait first.
- function `foldStream(driver: StorageDriver, stream: StreamId, through: number, batchSize: number): Promise<ConversationTree>`: Reads a stream from the start and folds it, stopping after `through`.
- function `listAgentConversations(driver: StorageDriver, query: AgentConversationQuery): Promise<readonly ConversationId[]>`: A tenant's conversations that belong to one agent, in the order the driver lists them.
- interface `MarkDeletedCommand`: Deletes the conversation.
- type `MarkDeletedResult`: What MarkDeletedCommand answers with.
- interface `MarkedConversation`: A conversation that was marked deleted and whose bytes are still here.
- interface `MarkedConversationQuery`: Which tenant to list marked conversations for, and how many to ask the driver for at a time.
- const `MESSAGE_APPENDED: "message.appended"`: The `message.appended` event type.
- type `MessageAppended`: A message joined the tree, and the head now points at it.
- interface `MessageDraft`: A message before it has a node id.
- interface `MessageNode`: One message in the conversation tree, with a link to its parent message.
- type `MessageRole`: Who the message came from.
- interface `MovePathCommand`: The head moves and nothing is appended: a rewind, or a switch between branches.
- function `openConversation(driver: StorageDriver, scope: ConversationScope, options: ConversationWriterOptions): Promise<ConversationWriter>`: Opens a conversation for writing and folds its tree.
- const `PATH_MOVED: "path.moved"`: The `path.moved` event type.
- type `PathMoved`: The `path.moved` event.
- interface `PathMovedPayload`: The head moved and nothing was appended: a rewind, or a switch between two branches that both already have messages.
- function `pathTo(tree: ConversationTree, node: NodeId | undefined): readonly MessageNode[]`: The messages from a root down to `node`, oldest first.
- interface `ProviderReasoning`: Signed reasoning the provider hands back and demands back verbatim to continue.
- function `secretHasher(config: SecretHashKey): SecretHasher`: Builds the hasher, checking the key once here rather than on every drop.
- type `SecretHasher`: Turns the plain hash of content into the keyed hash its tombstone keeps.
- interface `SecretHashKey`: The key Whorl uses to hash a dropped secret, so the hash can be checked later without keeping the secret.
- function `selectByPath(tree: ConversationTree, viewpoint: NodeId | undefined, items: readonly T[]): readonly T[]`: Keeps only the items anchored to a node on the path leading to `viewpoint`, and puts them in the same order as that path — the oldest node's items first.
- function `tagAtEmit(part: ContentPart, implied: "user-content" | "model-output" | "internal" | "tool-io" | "secret", hashSecret: SecretHasher): ContentPart`: Tags an untagged part, and drops a secret one.
- function `tagNodeAtEmit(node: MessageNode, hashSecret: SecretHasher): MessageNode`: Runs tagAtEmit over every part of a node: the body, the reasoning block, and the arguments of every tool call.
- interface `ToolCall`: One call the model asked for, as it sits on the assistant node that asked.
- const `TREE_EVENT_VERSIONS: Record<TreeEventType, number>`: The `v` each type writes: its payload's schema version, not the envelope's and not the stream's.
- type `TreeEvent`: Any event that changes the conversation tree or the conversation itself.
- type `TreeEventType`: The type name of any TreeEvent.
