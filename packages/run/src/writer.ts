/**
 * The run writer: one run stream of its own, and a borrowed conversation
 * writer.
 *
 * **A run never opens its own handle on the conversation stream.** This is not
 * a style preference. `SqliteDriver.open` runs `epoch = epoch + 1` and `append`
 * refuses a stale epoch, so a second `openWriter` on a live conversation fences
 * the writer already holding it, and the next user message throws
 * `StaleEpochError`. The run borrows the {@link ConversationWriter} the host
 * already has.
 *
 * Two things fall out of that, and both are good. The assistant message goes
 * through `appendMessage`, which already awaits its own flush to disk — so we
 * get the immediate flush a completed model response needs for free. And a
 * stale head on that append comes back as `{ok: false}` rather than throwing,
 * which is a real case: the user forked while the model was streaming.
 *
 * The run's own events buffer up and flush together once at the end of the
 * step: one disk write per step, so a crash can lose at most that step's
 * unflushed tail.
 */

import {
  encodeEvent,
  ENVELOPE_VERSION,
  newEventId,
  runId as toRunId,
  ulid,
  type ContentPart,
  type ConversationId,
  type EventId,
  type Initiator,
  type NodeId,
  type RunId,
  type RunScopedEvent,
  type StepId,
  type TenantId,
  type ToolCallId,
} from '@rrharvey/whorl-events'
import type {
  ApplyResult,
  CommandContext,
  ConversationWriter,
  MessageDraft,
} from '@rrharvey/whorl-conversation'
import {
  openWriter,
  type ConversationScope,
  type LogNotifier,
  type LogWriter,
  type StorageDriver,
  type StreamId,
} from '@rrharvey/whorl-log'
import {
  CONTEXT_ASSEMBLED,
  CONTEXT_COMPACTED,
  RUN_STATUS_CHANGED,
  RUN_STATUS_CHANGED_VERSION,
  type RunStatusChangedPayload,
  MODEL_OUTPUT_DELTA,
  MODEL_REASONING_DELTA,
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_EVENT_VERSIONS,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_ARGUMENTS_DELTA,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type ModelDeltaPayload,
  type RunEvent,
  type RunEventType,
  type TransientRunEvent,
  type TransientRunEventType,
} from './events.js'

/** The payload a given type carries, read straight off the event union. */
export type RunPayload<TType extends RunEventType> = Extract<RunEvent, { type: TType }>['payload']

export type DurableStageType = Exclude<RunEventType, TransientRunEventType>

/**
 * Who acted.
 *
 * `system` for everything the loop does on its own — it started the run, it
 * assembled the context, it sent the request. `model` only where the model is
 * the one that did something: the response events, their deltas, and the
 * assistant message. A model-initiated event and a system-initiated one run
 * through the same code and are different facts, which is the whole reason the
 * field exists.
 */
const INITIATOR: Record<RunEventType, Initiator> = {
  [RUN_STARTED]: 'system',
  [RUN_COMPLETED]: 'system',
  [RUN_FAILED]: 'system',
  [RUN_CANCELLED]: 'system',
  [RUN_PAUSED]: 'system',
  [STEP_STARTED]: 'system',
  [STEP_COMPLETED]: 'system',
  [STEP_FAILED]: 'system',
  [CONTEXT_ASSEMBLED]: 'system',
  [CONTEXT_COMPACTED]: 'system',
  [MODEL_REQUEST_STARTED]: 'system',
  // The service refused and the framework chose to try again. The model
  // produced nothing.
  [MODEL_REQUEST_RETRIED]: 'system',
  [MODEL_RESPONSE_COMPLETED]: 'model',
  [MODEL_RESPONSE_FAILED]: 'model',
  // Recovery closed it, in a later process. The model said nothing anyone saw.
  [MODEL_REQUEST_ABANDONED]: 'system',
  [MODEL_OUTPUT_DELTA]: 'model',
  [MODEL_REASONING_DELTA]: 'model',
  // The model asked, and the framework decided and ran. A tool result is not
  // model output, however much it ends up looking like a turn — `system` is the
  // honest answer, and `Initiator` has no fourth value to reach for.
  [TOOL_CALL_REQUESTED]: 'model',
  [TOOL_ARGUMENTS_DELTA]: 'model',
  [TOOL_CALL_AUTHORIZED]: 'system',
  [TOOL_CALL_DENIED]: 'system',
  [TOOL_CALL_STARTED]: 'system',
  [TOOL_CALL_COMPLETED]: 'system',
  [TOOL_CALL_FAILED]: 'system',
}

/**
 * The three streams a delta can belong to, and the type each becomes.
 *
 * All three share one counter per anchor, because all three are output from one
 * model request and a reader that wants their relative order gets it for free.
 */
const DELTA_TYPE = {
  output: MODEL_OUTPUT_DELTA,
  reasoning: MODEL_REASONING_DELTA,
  'tool-arguments': TOOL_ARGUMENTS_DELTA,
} as const

export type DeltaKind = keyof typeof DELTA_TYPE

/** Correlation the caller has to supply, because the writer cannot guess it. */
export interface StageRefs {
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId
}

export interface Staged {
  readonly seq: number
  readonly event: RunScopedEvent
}

/**
 * Where transient events go. Never awaited, and allowed to drop everything.
 *
 * A sink that throws would take the model call down with it, so the writer
 * swallows what it throws. Everything a transient event says turns up again in
 * a later durable event, which is what makes that safe.
 */
export type TransientSink = (event: TransientRunEvent) => void

export interface RunWriterOptions {
  /** Minted when absent. Supplied by a resumed run, or by a test that wants a fixed id. */
  readonly runId?: RunId
  /** Set on a sub-agent run. Find children by index on this, never by scanning payloads. */
  readonly parentRunId?: RunId
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly sink?: TransientSink
  /** Poked after every flush, so live readers in this process learn at once. */
  readonly notifier?: LogNotifier
}

/**
 * What a run borrows from its conversation: where it lives, the key that drops
 * secrets, and the two ways a run writes to the conversation's own stream.
 * `ConversationWriter` is the one that implements it for a turn.
 */
export type RunConversation = Pick<
  ConversationWriter,
  'scope' | 'appendMessage' | 'recordEvent' | 'dropIfSecret'
>

export class RunWriter {
  readonly runId: RunId
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly #log: LogWriter
  readonly #conversation: RunConversation
  readonly #context: CommandContext
  readonly #now: () => number
  readonly #sink: TransientSink | undefined
  readonly #parentRunId: RunId | undefined
  /** The event the next one was caused by. Threaded automatically; see {@link cause}. */
  #cause: EventId | undefined
  #anchor: EventId | undefined
  #deltaIndex = 0
  /**
   * Every durable event this writer has staged, kept for the run's whole
   * lifetime rather than just until it flushes.
   *
   * `LogWriter` drops a record out of its own buffer the moment it becomes
   * durable — there is no way to ask it "what has this stream got, flushed or
   * not". A run-scope fold needs exactly that: `foldRunSlotState` has to see
   * a slot write from three steps ago just as well as one from this step,
   * whether or not a flush has happened in between. This list is what makes
   * that true without a second flush point.
   */
  readonly #own: RunScopedEvent[] = []

  constructor(
    runId: RunId,
    log: LogWriter,
    conversation: RunConversation,
    context: CommandContext,
    options: RunWriterOptions,
  ) {
    this.runId = runId
    this.tenantId = conversation.scope.tenantId
    this.conversationId = conversation.scope.conversationId
    this.#log = log
    this.#conversation = conversation
    this.#context = context
    this.#now = options.now ?? Date.now
    this.#sink = options.sink
    this.#parentRunId = options.parentRunId
    this.#cause = context.causedBy
  }

  /** The run's own stream. Its `seq` space is separate from the conversation's. */
  get stream(): StreamId {
    return this.#log.stream
  }

  /**
   * What the next staged event will point `causedBy` at.
   *
   * The chain threads itself: each durable event is caused by the one before
   * it, across both streams. A loop that had to pass this by hand would get it
   * right until the first failure path.
   */
  get cause(): EventId | undefined {
    return this.#cause
  }

  get durableSeq(): number {
    return this.#log.durableSeq
  }

  get bufferedSeq(): number {
    return this.#log.bufferedSeq
  }

  /** Every durable event this writer has staged so far, flushed or not. See {@link #own}. */
  get ownEvents(): readonly RunScopedEvent[] {
    return this.#own
  }

  /**
   * Buffers one run-scoped event. Nothing reaches disk here.
   *
   * The envelope is minted inside the log writer's callback, because `seq`
   * lives inside the bytes it numbers.
   */
  stage<TType extends DurableStageType>(
    type: TType,
    payload: RunPayload<TType>,
    refs: StageRefs = {},
  ): Staged {
    const minted: RunScopedEvent[] = []
    const seq = this.#log.append((assigned) => {
      const event = this.#envelope(type, payload, refs, assigned)
      minted.push(event)
      return encodeEvent(event)
    })
    const event = minted[0]
    if (event === undefined) {
      throw new TypeError('the log writer did not mint the event')
    }
    this.#cause = event.id
    this.#own.push(event)
    return { seq, event }
  }

  /**
   * Buffers one run-scoped event of a type outside the run's fixed
   * vocabulary — the run-stream equivalent of `ConversationWriter.recordEvent`.
   *
   * Sync and buffered like {@link stage}, not async-and-flushed like the
   * conversation writer's version: a run writes many of these across one
   * step's lifetime, and everything else the run stages already batches
   * through one flush per step. `type`, `v`, and `initiator` are explicit
   * parameters rather than table lookups, because the caller — a slot
   * operation today — is not drawn from the fixed vocabulary {@link stage}
   * covers, and its initiator varies per call in a way a fixed table can't
   * express (system for a hook, model for an augmenting tool, user for a
   * direct mid-run write).
   */
  recordEvent(
    type: string,
    version: number,
    initiator: Initiator,
    payload: unknown,
    refs: StageRefs = {},
  ): Staged {
    const minted: RunScopedEvent[] = []
    const seq = this.#log.append((assigned) => {
      const event: RunScopedEvent = {
        ...this.#commonFields(type, version, initiator, refs),
        durability: 'durable',
        seq: assigned,
        payload,
      }
      minted.push(event)
      return encodeEvent(event)
    })
    const event = minted[0]
    if (event === undefined) {
      throw new TypeError('the log writer did not mint the event')
    }
    this.#cause = event.id
    this.#own.push(event)
    return { seq, event }
  }

  /**
   * Drops a secret out of one piece of content, for a caller building a
   * payload for {@link recordEvent}.
   *
   * Forwards to the borrowed {@link ConversationWriter}, which is the only
   * thing holding the secret-hashing key. A run never gets one of its own —
   * see the note at the top of this file about why the conversation writer
   * is borrowed rather than opened twice.
   */
  dropIfSecret(part: ContentPart): ContentPart {
    return this.#conversation.dropIfSecret(part)
  }

  /** Makes everything through `seq` durable, in order, and waits. */
  flushThrough(seq: number): Promise<void> {
    return this.#log.flushThrough(seq)
  }

  /**
   * One streamed delta, straight to the sink.
   *
   * It takes no `seq` and never touches the log. That is what keeps the durable
   * log gapless and lets `seq` recovery read the durable tail — nothing
   * droppable ever took a number.
   *
   * `deltaIndex` is one counter per anchor, shared by output and reasoning, so
   * a consumer can order a reasoning delta against the text delta beside it.
   * The counter lives here rather than in the loop because that invariant is
   * easy to state and easy to break.
   */
  delta(anchorId: EventId, kind: DeltaKind, text: string, refs: StageRefs = {}): void {
    if (this.#anchor !== anchorId) {
      this.#anchor = anchorId
      this.#deltaIndex = 0
    }
    const type = DELTA_TYPE[kind]
    const payload: ModelDeltaPayload = { anchorId, deltaIndex: this.#deltaIndex, text }
    this.#deltaIndex += 1
    // `type` again after the spread, so the literal survives and this is a
    // `TransientRunEvent` rather than a transient event of some type or other.
    this.#emit({ ...this.#common(type, refs), type, durability: 'transient', payload })
  }

  /**
   * Appends the assistant's message, through the conversation writer this run
   * borrowed.
   *
   * `initiator` is `model` and `causedBy` is the response that produced it.
   * The command awaits its own flush to disk, so this is the one place in
   * the turn that has to wait for a write — there is no second one to
   * remember.
   *
   * A `stale-head` result is returned, not thrown. The user forked while the
   * model was streaming, and that is a race, not a bug.
   */
  async appendMessage(
    draft: MessageDraft,
    expectedHeadNodeId: NodeId | undefined,
  ): Promise<ApplyResult> {
    const result = await this.#conversation.appendMessage({
      traceId: this.#context.traceId,
      initiator: 'model',
      principal: this.#context.principal,
      ...(this.#cause === undefined ? {} : { causedBy: this.#cause }),
      expectedHeadNodeId,
      ...draft,
    })
    // The chain crosses streams here. `step.completed` is caused by the message,
    // which lives on the conversation stream and has its own `seq` space.
    if (result.ok) this.#cause = result.eventId
    return result
  }

  /**
   * Writes a `run.status.changed` marker to the conversation stream, so a
   * client that only watches the conversation can learn which run is active.
   *
   * Best-effort: a run must not fail because a status note could not be
   * written, so an error here is swallowed. A marker left stale that way
   * self-corrects — a client that adopts the run reads the run stream, and
   * that stream is the source of truth. Sub-agent runs write no markers; the
   * conversation's own run is the one a client should follow.
   */
  async recordStatus(
    status: RunStatusChangedPayload['status'],
    toolCallId?: ToolCallId,
  ): Promise<void> {
    if (this.#parentRunId !== undefined) return
    const payload: RunStatusChangedPayload = {
      runId: this.runId,
      status,
      ...(toolCallId === undefined ? {} : { toolCallId }),
    }
    try {
      await this.#conversation.recordEvent(
        RUN_STATUS_CHANGED,
        RUN_STATUS_CHANGED_VERSION,
        payload,
        this.#context,
      )
    } catch {
      // Swallowed on purpose — see the doc comment above.
    }
  }

  /** Flushes what is buffered and releases the run stream. Leaves the conversation alone. */
  async close(): Promise<void> {
    await this.#log.close()
  }

  #emit(event: TransientRunEvent): void {
    if (this.#sink === undefined) return
    try {
      this.#sink(event)
    } catch {
      // A sink that throws must not take the model call down with it. Every
      // transient event repeats itself in a later durable one, so a dropped
      // delta costs a consumer nothing it cannot recover.
    }
  }

  #envelope<TType extends DurableStageType>(
    type: TType,
    payload: RunPayload<TType>,
    refs: StageRefs,
    seq: number,
  ): RunScopedEvent {
    return { ...this.#common(type, refs), durability: 'durable', seq, payload }
  }

  /** Everything both durability kinds share, which is the whole envelope but three fields. */
  #common(
    type: RunEventType,
    refs: StageRefs,
  ): Omit<RunScopedEvent, 'durability' | 'seq' | 'payload'> {
    return this.#commonFields(type, RUN_EVENT_VERSIONS[type], INITIATOR[type], refs)
  }

  /**
   * The same shared envelope fields as {@link #common}, but taking `v` and
   * `initiator` as arguments instead of looking them up in the fixed tables —
   * the seam {@link recordEvent} needs, since its type is not in either table.
   */
  #commonFields(
    type: string,
    v: number,
    initiator: Initiator,
    refs: StageRefs,
  ): Omit<RunScopedEvent, 'durability' | 'seq' | 'payload'> {
    return {
      id: newEventId(),
      type,
      ev: ENVELOPE_VERSION,
      v,
      conversationId: this.conversationId,
      ts: this.#now(),
      traceId: this.#context.traceId,
      tenantId: this.tenantId,
      initiator,
      principal: this.#context.principal,
      // `runId` present is what makes the event run-scoped.
      runId: this.runId,
      ...(this.#parentRunId === undefined ? {} : { parentRunId: this.#parentRunId }),
      ...(refs.stepId === undefined ? {} : { stepId: refs.stepId }),
      ...(refs.toolCallId === undefined ? {} : { toolCallId: refs.toolCallId }),
      ...(this.#cause === undefined ? {} : { causedBy: this.#cause }),
    }
  }
}

/**
 * Opens a run's own stream and returns a writer for it.
 *
 * The conversation writer is borrowed, never opened here — see the note at the
 * top of this file. `context.causedBy` is where the chain starts, and for a
 * normal turn that is the user's `message.appended`.
 */
export async function openRun(
  driver: StorageDriver,
  conversation: ConversationWriter,
  context: CommandContext,
  options: RunWriterOptions = {},
): Promise<RunWriter> {
  const id = options.runId ?? toRunId(`run_${ulid()}`)
  const stream: StreamId = {
    scope: 'run',
    tenantId: conversation.scope.tenantId,
    conversationId: conversation.scope.conversationId,
    runId: id,
  }
  const log = await openWriter(driver, stream, {
    principal: context.principal,
    ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
  })
  return new RunWriter(id, log, conversation, context, options)
}

/**
 * What a call run offers its caller: the run's id, staging, and making events
 * durable. It has no way to append a message or write to the conversation,
 * because a call writes nothing there.
 */
export type CallRun = Pick<RunWriter, 'runId' | 'stage' | 'flushThrough' | 'close'>

const NO_CONVERSATION =
  'a call run is not part of a conversation, so it cannot write to the conversation stream'

/** The collaborator a call run is built with. It is never reached through {@link CallRun}. */
function callConversation(scope: ConversationScope): RunConversation {
  return {
    scope,
    appendMessage: () => Promise.reject(new TypeError(NO_CONVERSATION)),
    recordEvent: () => Promise.reject(new TypeError(NO_CONVERSATION)),
    dropIfSecret: () => {
      throw new TypeError(NO_CONVERSATION)
    },
  }
}

/**
 * Opens a run's stream for one model call made outside any turn.
 *
 * Unlike {@link openRun} it takes a scope and no `ConversationWriter`. Opening a
 * conversation writer takes over the conversation's writer slot, so a host that
 * made calls from several requests at once would have each one cut off the
 * others, or would have to pool a writer per conversation and sweep the idle
 * ones. A call run needs neither. It writes only to its own stream, and a run
 * stream's writer slot is its own.
 *
 * What the conversation writer gave a turn for free, the caller has to check:
 * whether the conversation was marked deleted. `recordModelCall` does.
 */
export async function openCallRun(
  driver: StorageDriver,
  scope: ConversationScope,
  context: CommandContext,
  options: Pick<RunWriterOptions, 'runId' | 'now' | 'notifier'> = {},
): Promise<CallRun> {
  const id = options.runId ?? toRunId(`run_${ulid()}`)
  const stream: StreamId = {
    scope: 'run',
    tenantId: scope.tenantId,
    conversationId: scope.conversationId,
    runId: id,
  }
  const log = await openWriter(driver, stream, {
    principal: context.principal,
    ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
  })
  return new RunWriter(id, log, callConversation(scope), context, options)
}
