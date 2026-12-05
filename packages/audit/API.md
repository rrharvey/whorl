# @rrharvey/whorl-audit API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-audit.md) has the full comments.

- const `APPROVAL_PREFIX: "approval."`: Every approval event starts with this.
- const `AUDIT_FILTER_VERSION: 2`: The version of the filter this build ships.
- interface `AuditActor`: Who resolved a call that was waiting on someone.
- type `AuditBatch`: The audit records one batch of events produced, written to the store together with the reader's new position.
- interface `AuditContentRef`: Proof that a piece of content was what it was, holding none of it.
- type `AuditDetails`: What audit pulled out of the payload, or `undefined` when it has no reader for this type yet.
- interface `AuditFilter`: Decides which events become audit records.
- interface `AuditFilterSpec`: The settings `createAuditFilter` builds an AuditFilter from.
- type `AuditProjection`: The audit reader: it follows the log and writes audit records to a store.
- interface `AuditProjectionConfig`: What the audit reader needs: the driver, the shared stream hub, and the store it writes to.
- interface `AuditRecord`: One audit record: who did what, and when, for one event the filter kept.
- interface `AuditRecordOptions`: Which reader name and filter to use when turning events into audit records.
- re-export `AuditStoppedError`
- type `AuditStore`: Where audit records go.
- const `CONFIG_CHANGED: "config.changed"`: The type a configuration change will be written under, once something writes one.
- function `contentRef(part: ContentPart): AuditContentRef`: Strips a `ContentPart` down to proof.
- interface `ConversationDeletionMarkedDetails`: A conversation was deleted.
- function `createAuditFilter(spec: AuditFilterSpec): AuditFilter`: Builds a filter from a list of types and prefixes.
- function `createAuditProjection(config: AuditProjectionConfig): Projection`: Creates the audit reader.
- const `DEFAULT_AUDIT_FILTER: AuditFilter`: The audit filter a host gets when it names none.
- const `DEFAULT_AUDIT_READER: "audit"`: The name a projection saves its checkpoints under when nothing says otherwise.
- const `DEFAULT_AUDIT_TYPES: readonly string[]`: The default scope, in one place so a host can read it before deciding to widen it.
- class `MemoryAuditStore`: An audit store that keeps everything in a Map.
- re-export `readerLag`
- re-export `ReaderLag`
- re-export `ReaderLagOptions`
- function `toAuditRecord(event: DurableEvent, options: AuditRecordOptions): AuditRecord | undefined`: Turns one durable event into an audit record, or `undefined` when the filter leaves it out.
- interface `ToolCallAuthorizedDetails`: What an audit record keeps from `tool.call.authorized`.
- interface `ToolCallCompletedDetails`: What an audit record keeps from `tool.call.completed`.
- interface `ToolCallDeniedDetails`: What a `*.failed` payload carries, everywhere.
- interface `ToolCallExpiredDetails`: What an audit record keeps from `tool.call.expired`.
- interface `ToolCallFailedDetails`: What a `*.failed` payload carries, everywhere.
- interface `ToolCallRequestedDetails`: What an audit record keeps from `tool.call.requested`.
- interface `ToolCallStartedDetails`: What an audit record keeps from `tool.call.started`.
- re-export `UnreadableRecordError`
