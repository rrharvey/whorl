# @rrharvey/whorl-tools API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-tools.md) has the full comments.

- function `allowsTier(spec: ToolEvalSpec, tier: string): boolean`: Whether a spec allows the tier a replay is about to use.
- type `ArgumentsResult`: The arguments of a tool call, parsed, or the reason they could not be.
- function `canonicalArguments(spec: ToolEvalSpec, args: Readonly<Record<string, unknown>>): string`: The arguments as the `exact` tier sees them, with `incidentalFields` removed.
- function `canonicalArgumentsHash(spec: ToolEvalSpec, args: Readonly<Record<string, unknown>>): `${string}:${string}``: The exact-tier key.
- function `canonicalize(value: unknown): string`: The canonical JSON text for any value.
- function `defaultEvalSpec(effectful: boolean): ToolEvalSpec`: What a tool that registered no spec gets.
- interface `EffectfulEvalSpec`: The spec for a tool that changes the world.
- type `EffectfulMissPolicy`: What an effectful tool may do on a miss.
- interface `EffectfulTool`: A tool that changes the world: sends mail, moves money, writes a file.
- interface `EffectfulToolHandler`: A handler for a tool that changes the world, with the matching spec it may carry.
- const `FRAMEWORK_SUSPENSION_TIMEOUT_MS: number`: The answer when neither the tool nor the host says how long a suspended call may wait.
- interface `IdempotencyInput`: Everything the key is derived from, and nothing else.
- function `idempotencyKey(input: IdempotencyInput): string`: `whorl_<32 hex>` — short enough for providers that cap the header, and prefixed so it is recognizable in someone else's logs.
- function `identityArguments(spec: ToolEvalSpec, args: Readonly<Record<string, unknown>>): string | undefined`: The identity-tier key: only the arguments the spec named as `identityFields`, or `undefined` when the call supplied none of them.
- function `isMatchTier(value: string): value is "exact" | "identity" | "matcher" | "positional"`: Tells whether a string names a MatchTier.
- function `isMissPolicy(value: string): value is "fail" | "stub" | "simulate" | "live"`: Tells whether a string names a MissPolicy.
- const `MATCH_TIERS: readonly ["exact", "identity", "matcher", "positional"]`: Tried in order, first hit wins.
- type `MatchTier`: One of the ways a replay can match a recorded tool call.
- const `MISS_POLICIES: readonly ["fail", "stub", "simulate", "live"]`: What happens when no tier answered.
- type `MissPolicy`: What a replay does when no recorded call matches.
- const `NO_TOOLS: ToolRegistry`: The empty registry, for a run with no tools.
- type `OfflineEvalSpec`: The spec for a read-only tool that may not run during replay.
- type `OfflineMissPolicy`: What a tool with no `safeToReplayLive` claim may do on a miss.
- function `parseArguments(text: string): ArgumentsResult`: Parses a call's arguments, and says why not when it cannot.
- interface `ParseFailure`: A parse that found problems, with every problem listed.
- type `ParseResult`: The result of parsing untrusted input: the value, or the list of problems.
- interface `ParseSuccess`: A parse that found no problems, with the checked value.
- function `parseToolDeclaration(value: unknown): ParseResult<ToolDeclaration>`: Checks the shape the runtime reads on every request.
- function `parseToolEvalSpec(value: unknown, declaration: Pick<ToolDeclaration, "effectful">): ParseResult<ToolEvalSpec>`: Checks a tool's eval spec against the declaration it was registered with.
- type `ReadOnlyEvalSpec`: Either read-only spec.
- interface `ReadOnlyTool`: A tool that only reads: a clock, a search, a file read.
- interface `ReadOnlyToolHandler`: A handler for a read-only tool, with the matching spec it may carry.
- type `ReplayableEvalSpec`: The spec for a read-only tool whose source may drift between recording and replay: a search index, a document store.
- function `strictSchemaIssues(schema: Readonly<Record<string, unknown>>): string[]`: Lists every object in a strict tool's input schema that is not closed with `additionalProperties: false`.
- function `suspensionTimeoutMs(declared: number | undefined, hostDefault: number | undefined): number`: Three layers, most specific first: the tool's own declaration, then the host's run-wide default, then the framework's.
- type `ToolArguments`: The arguments a tool is called with, after parsing.
- interface `ToolContext`: What a handler is told about the call it is running.
- type `ToolDeclaration`: Two variants rather than one interface with optional fields, so `effectful` narrows: a tool that changes the world must say whether the key is safe to retry, and a tool that does not may not pretend to answer.
- class `ToolError`: A failure with a code worth recording.
- type `ToolEvalSpec`: Three variants rather than one interface with optional fields, so three rules from the eval design are compile errors instead of review comments: an effectful tool may only `fail` or `simulate`, only a tool claiming `safeToReplayLive` may go `live`, and a tool that declares `stub` must say what it stubs with.
- type `ToolHandler`: A union rather than a generic, so the declaration and the spec cannot disagree: an effectful tool may only be registered with an effectful spec.
- interface `ToolPathCall`: One call an assistant message asked for: its id and the tool's name.
- interface `ToolPathMessage`: One message on the path a call was made from, as the conversation tree holds it.
- function `toolRegistry(handlers: readonly ToolHandler[]): ToolRegistry`: Builds a registry, refusing two handlers with the same name, and a strict tool whose schema has an object without `additionalProperties: false`.
- interface `ToolRegistry`: Finds the handler for a tool name, and lists every tool declaration for the request sent to the model.
- interface `ToolResult`: What a tool answers with.
- interface `ToolScope`: Which conversation a call belongs to, and under which tenant.
- type `ToolSlotMember`: A slot's content as a tool hands it over: a value the model reads as it stands, or a pointer the slot's resolver turns into content.
- type `ToolSlotWrite`: One change a tool makes to a slot.
