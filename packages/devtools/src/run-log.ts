/**
 * What the person running `whorl-dev` reads in the terminal: a line for each
 * turn, model call and tool call, as it happens.
 *
 * It reads the log like every other view here, so a line can never disagree
 * with the screen. It hears about a run from the notifier, which every write
 * this process makes goes through. That covers a turn, an answered call, a
 * replay, and any run started inside one of those. A run another process
 * writes is on the screen and not in the terminal.
 *
 * A line never holds what was said. It does hold a failure's message, which
 * can quote content, because the reader is the developer at their own machine
 * and the message is what they need.
 */

import type { ContentPart, DurableEvent, ToolCallId } from '@rharvey/whorl/events'
import { decodeEvent } from '@rharvey/whorl/events/advanced'
import type {
  LogNotifier,
  LogRecord,
  StorageDriver,
  StreamHub,
  StreamId,
  StreamSubscription,
} from '@rharvey/whorl/log'
import { streamKey } from '@rharvey/whorl/log/advanced'
import type { MetricsRecord, ModelCallMetrics, PriceSheet } from '@rharvey/whorl/metrics'
import { createMetricsFold, totalUp } from '@rharvey/whorl/metrics/advanced'
import {
  GUARDRAIL_EVALUATED,
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_RETRIED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type Failure,
  type GuardrailEvaluatedPayload,
  type ModelRequestRetriedPayload,
  type RunPausedPayload,
  type RunStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallRequestedPayload,
} from '@rharvey/whorl/run'
import { endsRun } from '@rharvey/whorl/run/advanced'

/** The longest message a line repeats. A provider can answer with a page of HTML. */
const MAX_MESSAGE = 300
/** The failure code of a call somebody stopped. */
const CANCELLED = 'cancelled'

/**
 * One line about a run, for a terminal.
 *
 * @stable
 */
export interface RunLogLine {
  /** When it happened, from the event itself, in epoch milliseconds. */
  readonly at: number
  /**
   * `error` for a failed run, model call or tool call. `warn` for something
   * that slows or changes a run, such as a retry. `info` for the rest.
   */
  readonly level: 'info' | 'warn' | 'error'
  /** The line, with no time and no newline. */
  readonly text: string
}

export interface RunLogOptions {
  readonly driver: StorageDriver
  readonly hub: () => StreamHub
  readonly prices?: PriceSheet
  readonly write: (line: RunLogLine) => void
}

export interface RunLog {
  /** A notifier that passes everything on to `inner` and starts a run's lines at its first write. */
  notifier(inner: LogNotifier): LogNotifier
  close(): void
}

export function createRunLog(options: RunLogOptions): RunLog {
  // A run paused before this process started is read from its first event, to
  // learn its tools and its spend, and only what happens from now on is news.
  const startedAt = Date.now()
  const runs = new Map<string, StreamSubscription | undefined>()
  let closed = false

  function write(line: RunLogLine): void {
    if (closed || line.at < startedAt) return
    try {
      options.write(line)
    } catch {
      // A terminal that went away must not take the server with it.
    }
  }

  function follow(stream: StreamId): void {
    const key = streamKey(stream)
    if (closed || runs.has(key)) return
    const lines = createRunLines(stream, options)
    async function print(records: readonly LogRecord[]): Promise<void> {
      for (const record of records) {
        const decoded = decodeEvent(record.bytes)
        if (!decoded.ok || decoded.value.durability !== 'durable') continue
        // oxlint-disable-next-line eslint/no-await-in-loop -- lines keep the log's order
        for (const line of await lines(decoded.value)) write(line)
        if (endsRun(decoded.value)) runs.get(key)?.close()
      }
    }
    let queue = Promise.resolve()
    // Held before subscribing, so a run is never followed twice. A finished
    // run's key stays, for the same reason.
    runs.set(key, undefined)
    runs.set(
      key,
      options.hub().subscribe(stream, {
        fromSeq: 1,
        onRecords: (records) => {
          // One batch after another. A failure here costs lines and leaves the
          // run they describe unharmed.
          queue = queue.then(() => print(records)).catch(() => undefined)
        },
      }),
    )
  }

  return {
    notifier: (inner) => ({
      watch: (stream, listener) => inner.watch(stream, listener),
      notify(stream, tailSeq) {
        inner.notify(stream, tailSeq)
        if (stream.scope === 'run') follow(stream)
      },
    }),
    close() {
      closed = true
      for (const subscription of runs.values()) subscription?.close()
      runs.clear()
    },
  }
}

/** Folds one run's events into lines. */
function createRunLines(
  stream: StreamId,
  options: RunLogOptions,
): (event: DurableEvent) => Promise<readonly RunLogLine[]> {
  const tools = new Map<ToolCallId, string>()
  const rows: MetricsRecord[] = []
  // The metrics fold works out times, tokens and cost, so a line's figures are
  // the ones the screen shows.
  const metering = createMetricsFold(
    { stream, checkpointSeq: 0, driver: options.driver, signal: new AbortController().signal },
    {
      reader: 'devtools-run-log',
      ...(options.prices === undefined ? {} : { prices: options.prices }),
    },
  )
  // Awaited at the first event. Until then nothing else would hear it fail.
  void metering.catch(() => undefined)
  let label = 'turn'

  return async (event) => {
    const fold = await metering
    const added = event.seq >= (fold.fromSeq ?? 1) ? fold.fold(event) : []
    rows.push(...added)

    const line = (level: RunLogLine['level'], text: string): readonly RunLogLine[] => [
      { at: event.ts, level, text: printable(`${stream.conversationId}  ${text}`) },
    ]
    const tool = (): string =>
      event.toolCallId === undefined ? 'a tool' : (tools.get(event.toolCallId) ?? event.toolCallId)

    switch (event.type) {
      case RUN_STARTED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { runKind, agent } = event.payload as RunStartedPayload
        // A run inside another is a compaction or a sub-agent.
        label =
          event.parentRunId !== undefined
            ? 'inner run'
            : runKind === 'conversation'
              ? 'turn'
              : 'replay'
        return line('info', `${label} started${agent === undefined ? '' : ` (${agent})`}`)
      }

      case MODEL_REQUEST_RETRIED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const retried = event.payload as ModelRequestRetriedPayload
        const status = retried.status === undefined ? '' : ` ${retried.status}`
        return line(
          'warn',
          `  model attempt ${retried.attempt} failed, trying again in ${duration(retried.delayMs)}: ${retried.code}${status} ${oneLine(retried.message)}`,
        )
      }

      case MODEL_RESPONSE_COMPLETED:
      case MODEL_RESPONSE_FAILED:
      case MODEL_REQUEST_ABANDONED: {
        const call = added.find((row) => row.kind === 'model-call')
        if (call === undefined) return []
        const text = `  model ${parts([call.model ?? 'unknown', time(call.latencyMs), ...spend(call)])}`
        if (call.outcome === 'completed') return line('info', text)
        return failed(line, text, event)
      }

      case TOOL_CALL_REQUESTED:
        if (event.toolCallId !== undefined) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          tools.set(event.toolCallId, (event.payload as ToolCallRequestedPayload).name)
        }
        return []

      case TOOL_CALL_DENIED:
        return line('warn', `  tool ${tool()}  denied: ${reason(event)}`)

      case TOOL_CALL_COMPLETED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const done = event.payload as ToolCallCompletedPayload
        const text = `  tool ${parts([done.name, time(done.durationMs)])}`
        return done.isError
          ? line('error', `${text}  returned an error: ${textOf(done.result)}`)
          : line('info', text)
      }

      case TOOL_CALL_FAILED: {
        const call = added.find((row) => row.kind === 'tool-call')
        return failed(line, `  tool ${parts([tool(), time(call?.durationMs)])}`, event)
      }

      case GUARDRAIL_EVALUATED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const checked = event.payload as GuardrailEvaluatedPayload
        if (checked.verdict === 'allow') return []
        const why = checked.reasons === undefined ? '' : `: ${checked.reasons.join(', ')}`
        return line(
          checked.verdict === 'error' ? 'error' : 'warn',
          `  guardrail ${checked.guardrailId}  ${checked.verdict}${why}`,
        )
      }

      case RUN_PAUSED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { waitingFor } = event.payload as RunPausedPayload
        return line(
          'info',
          `${label} paused, waiting for ${waitingFor === 'approval' ? 'approval of' : 'a result from'} ${tool()}`,
        )
      }

      case RUN_COMPLETED:
        return line('info', `${label} completed${summary(rows)}`)

      case RUN_CANCELLED:
        return line('warn', `${label} cancelled${summary(rows)}`)

      case RUN_FAILED:
        return line(
          'error',
          `${label} failed${summary(rows)}: ${reason(event)} (run ${event.runId ?? 'unknown'})`,
        )

      default:
        return []
    }
  }
}

function failed(
  line: (level: RunLogLine['level'], text: string) => readonly RunLogLine[],
  text: string,
  event: DurableEvent,
): readonly RunLogLine[] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const stopped = (event.payload as Failure).code === CANCELLED
  return stopped
    ? line('warn', `${text}  cancelled`)
    : line('error', `${text}  failed: ${reason(event)}`)
}

function reason(event: DurableEvent): string {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { code, message } = event.payload as Failure
  return `${code} ${oneLine(message)}`.trimEnd()
}

/** The run's time and what its own model calls used, in brackets. */
function summary(rows: readonly MetricsRecord[]): string {
  const run = rows.find((row) => row.kind === 'run')
  const totals = totalUp(rows)
  const said = [
    count(totals.modelCalls, 'model call'),
    count(totals.toolCalls, 'tool call'),
    ...tokens(totals),
    ...(totals.cost === undefined
      ? []
      : [
          `${totals.unpriced + totals.unmetered > 0 ? 'at least ' : ''}${money(totals.cost.amount, totals.cost.currency)}`,
        ]),
  ].filter((part) => part !== '')
  const took = run?.durationMs === undefined ? '' : ` in ${duration(run.durationMs)}`
  return `${took}${said.length === 0 ? '' : ` [${said.join(', ')}]`}`
}

function spend(call: ModelCallMetrics): readonly string[] {
  const said = [
    ...(call.usage === undefined
      ? []
      : tokens({ cacheReadTokens: 0, cacheWriteTokens: 0, ...call.usage })),
    ...(call.cost.state === 'priced' ? [money(call.cost.amount, call.cost.currency)] : []),
  ]
  return said.length === 0 ? [] : [`[${said.join(', ')}]`]
}

/** Cached tokens count as input here, because the model read them. */
function tokens(used: {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}): readonly string[] {
  const input = used.inputTokens + used.cacheReadTokens + used.cacheWriteTokens
  if (input + used.outputTokens === 0) return []
  const cached = used.cacheReadTokens === 0 ? '' : ` (${whole(used.cacheReadTokens)} cached)`
  return [`${whole(input)} in${cached}`, `${whole(used.outputTokens)} out`]
}

function parts(said: readonly string[]): string {
  return said.filter((part) => part !== '').join('  ')
}

function count(amount: number, noun: string): string {
  return amount === 0 ? '' : `${amount} ${noun}${amount === 1 ? '' : 's'}`
}

function whole(amount: number): string {
  return amount.toLocaleString('en-US')
}

function money(amount: number, currency: string): string {
  return `${amount.toFixed(4)} ${currency}`
}

function time(ms: number | undefined): string {
  return ms === undefined ? '' : duration(ms)
}

function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

function textOf(part: ContentPart): string {
  return part.kind === 'inline' ? oneLine(part.data) : `${part.mediaType}, ${part.bytes} bytes`
}

/**
 * The text with no control characters. A model picks a tool's name and a
 * provider words an error, and either could otherwise move the cursor or
 * repaint the terminal.
 */
function printable(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
}

/** A message on one line, with its runs of spaces closed up and its length capped. */
function oneLine(text: string): string {
  const clean = printable(text).replace(/\s+/g, ' ').trim()
  return clean.length > MAX_MESSAGE ? `${clean.slice(0, MAX_MESSAGE)}…` : clean
}
