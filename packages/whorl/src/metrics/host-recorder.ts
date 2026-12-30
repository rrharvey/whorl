/**
 * A recorder for the outside work a tool or a check does, for a host that keeps
 * no table of its own.
 *
 * A tool handler wraps each outside call in `record`. The recorder times the
 * call, writes a host record keyed on the run and the tool call, and answers as
 * the `hostRecords` provider the dev tools read. The rows sit in a store beside
 * the log and never in the log itself, so writing one changes nothing a run
 * reads back.
 *
 * The recorder writes each record twice. A `running` row goes in before the work
 * starts, so a process that dies mid-call still leaves a row saying the money
 * may have been spent. The final row replaces it when the work ends. Both
 * writes are awaited, so a reader that wakes on the tool call's closing event
 * finds the final row.
 *
 * A store that fails never fails the work. The recorder hands the failure to
 * `onError` and carries on, because a missing record costs a line in a report
 * and a failed tool costs the user their answer.
 */

import type { RunId } from '../events/index.js'
import type { ConversationScope } from '../log/index.js'
import type { NormalizedUsage } from '../run/index.js'
import type {
  HostModelAttempt,
  HostModelCall,
  HostModelFailure,
  HostModelRequest,
  HostModelResponse,
  HostModelUsage,
  HostRecord,
  HostRecordsProvider,
} from './host-record.js'
import type { MeteredSpend } from './price.js'

/**
 * Where a record was made. A tool's context, a reply check's input and a hook's
 * context each already hold these fields, so a handler passes its own context
 * as it is. The recorder copies these fields and nothing else.
 *
 * @stable
 */
export interface HostRecordContext {
  readonly scope: ConversationScope
  readonly runId: RunId
  readonly toolCallId?: string
  readonly stepIndex?: number
}

/**
 * What the work names about itself before it starts.
 *
 * @stable
 */
export interface HostRecordStart {
  /** A short word the host picks, such as `model` or `search`. */
  readonly kind: string
  /** One line for the row, such as `forecast search`. */
  readonly label: string
}

/**
 * What the work reports about itself while it runs. Calls after the work ends are ignored.
 *
 * @stable
 */
export interface HostRecordItem {
  /**
   * The token counts of a model call. Calls naming the same model add up. A
   * record holds one model, so naming a second model throws. Record that call
   * in a record of its own.
   */
  modelUsage(
    model: { readonly providerId: string; readonly model: string },
    usage: NormalizedUsage,
  ): void
  /** A quantity the price sheet prices by meter, such as one search query. Calls naming the same meter add up. */
  spend(meter: string, quantity: number): void
  /** An amount in US dollars the host already knows. Calls add up. */
  costUsd(amount: number): void
  /** Short facts shown beside the row, such as a result count. Later calls add to earlier ones. */
  facts(facts: Readonly<Record<string, string | number | boolean>>): void
  /**
   * What the work was given, such as a search's query. Dropped unless the
   * recorder was created with `keepPayloads`, because it can hold a user's words.
   */
  input(value: unknown): void
  /** What the work answered, such as a search's results. Dropped unless the recorder was created with `keepPayloads`. */
  output(value: unknown): void
  /**
   * What a model call asked for, which makes the record a model call. Dropped
   * unless the recorder was created with `keepPayloads`.
   */
  modelRequest(request: HostModelRequest): void
  /**
   * What a model call answered. The stop reason is always kept. The parts are
   * dropped unless the recorder was created with `keepPayloads`.
   */
  modelResponse(response: HostModelResponse): void
  /**
   * One attempt of a model call that failed and is going out again. Call it
   * once for each, in order. Left out, `ts` is the recorder's clock now. The
   * message is dropped unless the recorder was created with `keepPayloads`,
   * because an error message can quote the request it failed on.
   */
  modelAttempt(attempt: Omit<HostModelAttempt, 'ts'> & { readonly ts?: number }): void
  /**
   * Why a model call ended in an error. The message is dropped unless the
   * recorder was created with `keepPayloads`.
   */
  modelFailure(failure: HostModelFailure): void
  /**
   * Anything else worth keeping, such as a provider's own request and response
   * bodies, shown as JSON. Dropped unless the recorder was created with
   * `keepPayloads`, because a body can hold a secret.
   */
  payload(value: unknown): void
}

/**
 * Where a recorder keeps its rows.
 *
 * @stable
 */
export interface HostRecordStore {
  /** Writes the record, replacing one with the same id in the same conversation. */
  put(scope: ConversationScope, record: HostRecord): Promise<void>
  /** Every record of the conversation made under one of these runs, in any order. */
  read(scope: ConversationScope, runIds: readonly RunId[]): Promise<readonly HostRecord[]>
  /** Removes every record of the conversation and answers with how many there were. */
  erase(scope: ConversationScope): Promise<number>
}

/**
 * Records the work a tool does inside its call, such as a paid outside call,
 * keyed by the run and tool call.
 *
 * @stable
 */
export interface HostRecorder {
  /**
   * Times `work`, records how it ended, and hands back its answer. A throw is
   * recorded as `failed` and thrown again. The record keeps nothing the error
   * said, because an error message can quote the request it failed on.
   */
  record<T>(
    context: HostRecordContext,
    start: HostRecordStart,
    work: (item: HostRecordItem) => Promise<T> | T,
  ): Promise<T>
  /** The reader the dev tools ask. Pass it as `hostRecords`. */
  readonly provider: HostRecordsProvider
  /** Removes every record of the conversation. The host calls it when it destroys one. */
  erase(scope: ConversationScope): Promise<number>
  /**
   * Gives a recorder created without a store the store it should write to.
   * `whorl-dev` calls it once the database is open, because the config that
   * creates the recorder loads first. It may be called again before any record
   * is written. It throws when a store was passed at creation, or once a record
   * was written, because rows already in memory would be lost.
   */
  bind(store: HostRecordStore): void
  /** Whether {@link HostRecorder.bind} would accept a store now. */
  readonly canBind: boolean
}

/**
 * Where a host recorder writes, its clock, and whether it keeps request bodies.
 *
 * @stable
 */
export interface HostRecorderOptions {
  /** Where rows go. Without one, they stay in memory until `bind` gives the recorder a store. */
  readonly store?: HostRecordStore
  /** The clock for a record's times. Pass the one the run uses, so the two line up. */
  readonly now?: () => number
  /**
   * Keeps what `item.payload`, `item.input`, `item.output` and
   * `item.modelRequest` are given, the parts of a model response, and what an
   * error said. Off by default, because each can hold a user's words or a secret.
   */
  readonly keepPayloads?: boolean
  /** Hears a store failure. The work carries on either way. Defaults to `console.error`. */
  readonly onError?: (error: unknown, record: HostRecord) => void
}

/**
 * Rows in a `Map`, which last as long as the process. Suits a test.
 *
 * @stable
 */
export class MemoryHostRecordStore implements HostRecordStore {
  readonly #rows = new Map<string, Map<string, HostRecord>>()

  put(scope: ConversationScope, record: HostRecord): Promise<void> {
    const key = scopeKey(scope)
    let rows = this.#rows.get(key)
    if (rows === undefined) {
      rows = new Map()
      this.#rows.set(key, rows)
    }
    rows.set(record.id, structuredClone(record))
    return Promise.resolve()
  }

  read(scope: ConversationScope, runIds: readonly RunId[]): Promise<readonly HostRecord[]> {
    const wanted = new Set<string>(runIds)
    const rows = [...(this.#rows.get(scopeKey(scope))?.values() ?? [])]
    return Promise.resolve(
      rows.filter((record) => wanted.has(record.runId)).map((record) => structuredClone(record)),
    )
  }

  erase(scope: ConversationScope): Promise<number> {
    const key = scopeKey(scope)
    const count = this.#rows.get(key)?.size ?? 0
    this.#rows.delete(key)
    return Promise.resolve(count)
  }
}

function scopeKey(scope: ConversationScope): string {
  return JSON.stringify([scope.tenantId, scope.conversationId])
}

/**
 * Creates a host recorder. Without a store, rows stay in memory until the dev tools bind one.
 *
 * @stable
 */
export function createHostRecorder(options: HostRecorderOptions = {}): HostRecorder {
  const now = options.now ?? Date.now
  const onError = options.onError ?? reportToConsole
  const passed = options.store !== undefined
  let store: HostRecordStore = options.store ?? new MemoryHostRecordStore()
  let written = false

  const put = async (scope: ConversationScope, record: HostRecord): Promise<void> => {
    written = true
    try {
      await store.put(scope, record)
    } catch (error) {
      try {
        onError(error, record)
      } catch {
        // A listener that throws must not fail the work either.
      }
    }
  }

  return {
    async record<T>(
      context: HostRecordContext,
      start: HostRecordStart,
      work: (item: HostRecordItem) => Promise<T> | T,
    ): Promise<T> {
      // Only the two scope fields, so a tool's whole scope object never lands in a row.
      const scope: ConversationScope = {
        tenantId: context.scope.tenantId,
        conversationId: context.scope.conversationId,
      }
      const base: HostRecord = {
        id: newRecordId(),
        ts: now(),
        runId: context.runId,
        ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
        ...(context.stepIndex === undefined ? {} : { stepIndex: context.stepIndex }),
        kind: start.kind,
        label: start.label,
      }
      await put(scope, { ...base, outcome: 'running' })

      const lines = new LineItems(options.keepPayloads === true, now)
      let answer: T
      try {
        answer = await work(lines.item)
      } catch (error) {
        lines.close()
        await put(scope, { ...base, endedTs: now(), outcome: 'failed', ...lines.fields() })
        throw error
      }
      lines.close()
      await put(scope, { ...base, endedTs: now(), outcome: 'completed', ...lines.fields() })
      return answer
    },

    provider: (scope, runIds) => store.read(scope, runIds),

    erase: (scope) => store.erase(scope),

    bind(next) {
      if (passed)
        throw new Error('this recorder was created with a store, so it cannot take another')
      if (written) {
        throw new Error('this recorder has already written records, which a new store would lose')
      }
      store = next
    },

    get canBind() {
      return !passed && !written
    },
  }
}

function reportToConsole(error: unknown, record: HostRecord): void {
  console.error(`whorl host recorder: could not write record ${record.id}`, error)
}

function newRecordId(): string {
  return `hr_${globalThis.crypto.randomUUID()}`
}

/** The line items one piece of work reports, gathered until it ends. */
class LineItems {
  readonly #keepPayloads: boolean
  #closed = false
  #modelUsage: HostModelUsage | undefined
  readonly #spend = new Map<string, number>()
  #costUsd: number | undefined
  #facts: Record<string, string | number | boolean> | undefined
  #payload: { readonly value: unknown } | undefined
  #input: { readonly value: unknown } | undefined
  #output: { readonly value: unknown } | undefined
  #request: HostModelRequest | undefined
  #response: HostModelResponse | undefined
  readonly #attempts: HostModelAttempt[] = []
  #failure: HostModelFailure | undefined
  readonly #now: () => number

  constructor(keepPayloads: boolean, now: () => number) {
    this.#keepPayloads = keepPayloads
    this.#now = now
  }

  readonly item: HostRecordItem = {
    modelUsage: (model, usage) => {
      if (this.#closed) return
      const earlier = this.#modelUsage
      if (earlier === undefined) {
        this.#modelUsage = { providerId: model.providerId, model: model.model, usage: { ...usage } }
        return
      }
      if (earlier.providerId !== model.providerId || earlier.model !== model.model) {
        throw new Error(
          `this record already holds ${earlier.providerId}/${earlier.model}. Record the call to ${model.providerId}/${model.model} in a record of its own.`,
        )
      }
      this.#modelUsage = { ...earlier, usage: addUsage(earlier.usage, usage) }
    },
    spend: (meter, quantity) => {
      if (this.#closed) return
      checkAmount(quantity, `the quantity for ${meter}`)
      this.#spend.set(meter, (this.#spend.get(meter) ?? 0) + quantity)
    },
    costUsd: (amount) => {
      if (this.#closed) return
      checkAmount(amount, 'a cost')
      this.#costUsd = (this.#costUsd ?? 0) + amount
    },
    facts: (facts) => {
      if (this.#closed) return
      this.#facts = { ...this.#facts, ...facts }
    },
    input: (value) => {
      if (this.#closed || !this.#keepPayloads) return
      this.#input = { value }
    },
    output: (value) => {
      if (this.#closed || !this.#keepPayloads) return
      this.#output = { value }
    },
    modelRequest: (request) => {
      if (this.#closed || !this.#keepPayloads) return
      this.#request = request
    },
    modelResponse: (response) => {
      if (this.#closed) return
      const kept: HostModelResponse = {
        ...(this.#keepPayloads && response.parts !== undefined ? { parts: response.parts } : {}),
        ...(response.stopReason === undefined ? {} : { stopReason: response.stopReason }),
      }
      this.#response = Object.keys(kept).length === 0 ? undefined : kept
    },
    modelAttempt: (attempt) => {
      if (this.#closed) return
      this.#attempts.push({
        ts: attempt.ts ?? this.#now(),
        ...(attempt.status === undefined ? {} : { status: attempt.status }),
        ...(attempt.code === undefined ? {} : { code: attempt.code }),
        ...(this.#keepPayloads && attempt.message !== undefined
          ? { message: attempt.message }
          : {}),
        ...(attempt.delayMs === undefined ? {} : { delayMs: attempt.delayMs }),
      })
    },
    modelFailure: (failure) => {
      if (this.#closed) return
      const kept: HostModelFailure = {
        ...(failure.code === undefined ? {} : { code: failure.code }),
        ...(this.#keepPayloads && failure.message !== undefined
          ? { message: failure.message }
          : {}),
        ...(failure.status === undefined ? {} : { status: failure.status }),
      }
      this.#failure = Object.keys(kept).length === 0 ? undefined : kept
    },
    payload: (value) => {
      if (this.#closed || !this.#keepPayloads) return
      this.#payload = { value }
    },
  }

  close(): void {
    this.#closed = true
  }

  fields(): Partial<HostRecord> {
    const spend: MeteredSpend[] = [...this.#spend].map(([meter, quantity]) => ({ meter, quantity }))
    const modelCall: HostModelCall = {
      ...(this.#request === undefined ? {} : { request: this.#request }),
      ...(this.#response === undefined ? {} : { response: this.#response }),
      ...(this.#attempts.length === 0 ? {} : { attempts: this.#attempts }),
      ...(this.#failure === undefined ? {} : { failure: this.#failure }),
    }
    return {
      ...(this.#modelUsage === undefined ? {} : { modelUsage: this.#modelUsage }),
      ...(spend.length === 0 ? {} : { spend }),
      ...(this.#costUsd === undefined ? {} : { costUsd: this.#costUsd }),
      ...(this.#facts === undefined ? {} : { facts: this.#facts }),
      ...(this.#input === undefined ? {} : { input: this.#input.value }),
      ...(this.#output === undefined ? {} : { output: this.#output.value }),
      ...(Object.keys(modelCall).length === 0 ? {} : { modelCall }),
      ...(this.#payload === undefined ? {} : { payload: this.#payload.value }),
    }
  }
}

function checkAmount(value: number, what: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${what} must be a finite number of 0 or more, got ${value}`)
  }
}

function addUsage(a: NormalizedUsage, b: NormalizedUsage): NormalizedUsage {
  const cacheRead = sumOptional(a.cacheReadTokens, b.cacheReadTokens)
  const cacheWrite = sumOptional(a.cacheWriteTokens, b.cacheWriteTokens)
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  }
}

function sumOptional(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0)
}
