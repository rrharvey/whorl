/**
 * The Request tab of a model call: what, exactly, was sent to the model.
 *
 * The record keeps a hash of the request and not the request. So the server
 * rebuilds the request from the record and compares hashes, and this tab says
 * which of three things happened. A rebuild whose hash matches is the bytes
 * that were sent. A rebuild whose hash differs is shown under a warning,
 * because the model was sent something else. When nothing could be rebuilt,
 * the tab shows what the record alone holds and marks it `as configured`. The
 * system section is the exception. It never reads a slot's text, so the
 * server rebuilds it from the record and the tab shows it exactly.
 *
 * A rebuilt request reads two ways. "Parts" lists the blocks the request was
 * rendered from, in order, each with its text and size. "Body" is the request
 * body itself.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  RequestBlock,
  RequestPart,
  SlotMemberView,
  StepRecord,
  StepRequest,
  StepSlots,
} from '../../../dist/advanced.js'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { isNotConfigured } from '../api.js'
import { textsOf, type Thing } from '../chat.js'
import { Badge } from '../components/Badge.jsx'
import { callPreview, ContentParts } from '../components/ContentParts.jsx'
import { CopyButton } from '../components/CopyButton.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { errorMessage } from '../components/Notice.jsx'
import type { Context } from '../folds.js'
import { formatExactBytes, formatInt, formatShare } from '../format.js'
import type { RebuiltRequest } from '../request-diff.js'
import { Callout, CliFoot, Exact, ExactParts } from './pieces.jsx'
import { Fact } from './RunSections.jsx'

/** What a slot member's pin says it is: the thing a `ref` points at, or that the value is on the record. */
function memberPin(view: SlotMemberView): string {
  if (view.member.kind === 'value') return 'value on the record'
  const version = view.member.versionId
  return `ref ${view.member.ref} @ ${version.length > 20 ? `${version.slice(0, 20)}…` : version}`
}

/**
 * One slot member as the record and the agent's resolver give it. A `ref`
 * member's text is read again from its source, and the source may have
 * changed, so a line under the text says how the text was found.
 */
function SlotMember(props: { readonly slot: string; readonly view: SlotMemberView }) {
  const shown = () => props.view.shown
  return (
    <div class="ctx-msg">
      <span class="ctx-role mono">slot</span>
      <div class="ctx-body">
        <p class="ctx-text mono">
          {props.slot}
          <Show when={props.view.key}>{(key) => ` · ${key()}`}</Show>
        </p>
        <Show
          when={shown().status !== 'unavailable' ? shown() : undefined}
          keyed
          fallback={<p class="rail-hint">{unavailableReason(shown())}</p>}
        >
          {(found) => (
            <>
              <Show when={found.status === 'drifted'}>
                <p class="rail-hint">
                  <span class="mark mark-dev">drifted</span> The source has changed since this step.
                  This is what it says now, and the model saw something else.
                </p>
              </Show>
              <Exact text={'text' in found ? found.text : ''} class="ctx-prompt" />
            </>
          )}
        </Show>
        <p class="rail-hint mono">{memberPin(props.view)}</p>
      </div>
    </div>
  )
}

function unavailableReason(shown: SlotMemberView['shown']): string {
  return shown.status === 'unavailable' ? `Text not shown: ${shown.reason}.` : ''
}

function SlotBlock(props: {
  readonly step: Extract<StepSlots, { slots: unknown }>
  readonly side: 'before' | 'after'
}) {
  return (
    <For each={props.step.slots.filter((slot) => slot.position === props.side)}>
      {(slot) => (
        <For each={slot.members}>{(view) => <SlotMember slot={slot.slot} view={view} />}</For>
      )}
    </For>
  )
}

function slotMemberCount(step: StepSlots | undefined): number {
  if (step === undefined || !('slots' in step)) return 0
  return step.slots.reduce((sum, slot) => sum + slot.members.length, 0)
}

/**
 * What the record alone says a model call was sent.
 *
 * The server sends the step's system section whenever the record gives it,
 * which is the agent's prompt, the skill catalog, the date line and the notice on reading slot
 * content and tool results. That section never depends on a slot's text, so
 * it is exact even here, and it shows as the block it was sent as. Without
 * it, the tab falls back to the prompt the agent configured, and the heading
 * says the rest is missing.
 */
function AsConfigured(props: {
  readonly context: Context
  readonly slots: StepSlots | undefined
  readonly systemBlock: RequestBlock | undefined
  readonly onInspect: (thing: Thing) => void
}) {
  const shown = () => {
    const step = props.slots
    return step !== undefined && 'slots' in step ? step : undefined
  }
  // Each slot goes on its own side, so a step can have slots in front of the
  // messages and after them at once.
  const on = (side: 'before' | 'after') => {
    const step = shown()
    return step?.slots.some((slot) => slot.position === side) === true ? step : undefined
  }
  const before = () => on('before')
  const after = () => on('after')
  return (
    <>
      <p class="rail-hint mono">
        {props.context.messages.length}{' '}
        {props.context.messages.length === 1 ? 'message' : 'messages'}
        <Show when={props.context.tools} keyed>
          {(tools) => ` · ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'} offered`}
        </Show>
        <Show when={slotMemberCount(props.slots) > 0}>
          {` · ${slotMemberCount(props.slots)} slot ${slotMemberCount(props.slots) === 1 ? 'member' : 'members'}`}
        </Show>
      </p>
      <Show
        when={props.slots !== undefined && 'unavailable' in props.slots ? props.slots : undefined}
        keyed
      >
        {(step) => (
          <p class="rail-hint">Slots not shown: {'unavailable' in step ? step.unavailable : ''}.</p>
        )}
      </Show>
      <Show when={props.systemBlock} keyed>
        {(block) => (
          <>
            <p class="rail-hint">
              The system section reads only what the record states, never a slot's text. So this
              block is exactly what was sent, even though the rest of the request could not be
              rebuilt.
            </p>
            <Block block={block} index={0} drifted={new Set()} onInspect={props.onInspect} />
          </>
        )}
      </Show>
      <Show when={props.systemBlock === undefined ? props.context.systemPrompt : undefined} keyed>
        {(prompt) => (
          <details class="ctx-fold" open>
            <summary class="mono">systemPrompt · as configured</summary>
            <p class="rail-hint">
              This is the prompt the agent configured, alone. Assembly may have added a date line
              and a notice on reading slot content after it. Only a rebuilt request shows those.
            </p>
            <Exact text={prompt} class="ctx-prompt" />
          </details>
        )}
      </Show>
      <ToolsOffered tools={props.context.tools ?? []} />
      <Show when={before()} keyed>
        {(step) => <SlotBlock step={step} side="before" />}
      </Show>
      <For
        each={props.context.messages}
        fallback={<p class="rail-hint">The conversation held no message yet.</p>}
      >
        {(message) => (
          <div class="ctx-msg">
            <span class="ctx-role mono">{message.role}</span>
            <div class="ctx-body">
              <Show when={message.node.parts.length > 0 || message.node.toolCalls === undefined}>
                <Show
                  when={textsOf(message.node)}
                  keyed
                  fallback={<ContentParts parts={message.node.parts} />}
                >
                  {(words) => (
                    <For each={words}>{(text) => <Exact text={text} class="ctx-text" />}</For>
                  )}
                </Show>
              </Show>
              <For each={message.node.toolCalls}>
                {(asked) => <p class="ctx-text mono">{callPreview(asked)}</p>}
              </For>
            </div>
          </div>
        )}
      </For>
      <Show when={after()} keyed>
        {(step) => <SlotBlock step={step} side="after" />}
      </Show>
    </>
  )
}

/**
 * The tools a request offered: each one's name, description and input schema,
 * and a `strict` chip on a tool whose arguments the provider had to match to
 * the schema. After them, greyed out, the tools a skill held back on this
 * step, each with the skills whose load would offer it.
 */
export function ToolsOffered(props: {
  readonly tools: readonly {
    readonly name: string
    readonly description: string
    readonly inputSchema: unknown
    readonly strict?: boolean
  }[]
  readonly held?: readonly { readonly name: string; readonly skills: readonly string[] }[]
}) {
  const held = () => props.held ?? []
  return (
    <Show when={props.tools.length > 0 || held().length > 0}>
      <details class="ctx-fold">
        <summary class="mono">
          tools · {props.tools.length} offered
          <Show when={held().length > 0}>{` · ${held().length} held back`}</Show>
        </summary>
        <For each={props.tools}>
          {(tool) => (
            <div class="ctx-msg">
              <span class="ctx-role mono">tool</span>
              <div class="ctx-body">
                <p class="ctx-text mono">
                  {tool.name}
                  <Show when={tool.strict === true}>
                    {' '}
                    <span
                      class="chip"
                      title="The provider had to match the arguments to the schema"
                    >
                      strict
                    </span>
                  </Show>
                </p>
                <Show when={tool.description}>
                  <p class="ctx-text">{tool.description}</p>
                </Show>
                <details class="ctx-schema">
                  <summary class="mono">inputSchema</summary>
                  <JsonView value={tool.inputSchema} label="inputSchema" />
                </details>
              </div>
            </div>
          )}
        </For>
        <For each={held()}>
          {(tool) => (
            <div
              class="ctx-msg held-tool"
              title="Not in this request. A skill holds the tool back until it is loaded."
            >
              <span class="ctx-role mono">tool</span>
              <div class="ctx-body">
                <p class="ctx-text mono">
                  {tool.name} <span class="chip">held back</span>
                </p>
                <p class="ctx-text">
                  Offered once{' '}
                  {tool.skills.length === 1 ? 'this skill is' : 'one of these skills is'} loaded:{' '}
                  {tool.skills.join(', ')}
                </p>
              </div>
            </div>
          )}
        </For>
      </details>
    </Show>
  )
}

/** What one part is, beyond its text: a tool's name and call id, a slot's source and trust. */
function partMeta(part: RequestPart): string {
  if (part.kind === 'tool-call') return `tool-call · ${part.name ?? ''} · ${part.toolCallId ?? ''}`
  if (part.kind === 'tool-result') {
    return `tool-result · ${part.toolCallId ?? ''}${part.isError === true ? ' · isError' : ''}`
  }
  if (part.kind === 'data') return `slot · ${part.source ?? ''} · ${part.trust ?? ''}`
  if (part.kind === 'media') return `media${part.name === undefined ? '' : ` · ${part.name}`}`
  return ''
}

/** One block of the request: where it sits, who speaks, what it weighs, and its full text. */
export function Block(props: {
  readonly block: RequestBlock
  readonly index: number
  readonly drifted: ReadonlySet<string>
  /** The stretches of messages a summary stands in for, off the step's record. */
  readonly substitutions?: StepRecord['substitutions'] | undefined
  readonly onInspect: (thing: Thing) => void
}) {
  return (
    <article class="blk" data-region={props.block.region}>
      <header class="blk-head">
        <span class="blk-n mono">{props.index + 1}</span>
        <span class={`blk-region blk-region-${props.block.region}`}>{props.block.region}</span>
        <span class="blk-role mono">{props.block.role}</span>
        <Show when={props.block.nodeId} keyed>
          {(nodeId) => (
            <button
              type="button"
              class="link-button mono blk-node"
              title="Open the message this block was made from"
              onClick={() => props.onInspect({ kind: 'message', nodeId })}
            >
              {nodeId}
            </button>
          )}
        </Show>
        <Show when={props.block.region === 'notes'}>
          <span
            class="mark mark-dev"
            title="The loop added this block after a guardrail held back a reply and asked the model to write it again. It is not a message in the conversation."
          >
            guardrail note
          </span>
        </Show>
        <Show when={props.block.synthesized}>
          <span
            class="mark mark-dev"
            title="Assembly wrote this tool result itself, because the conversation held a tool call nothing had answered. See deviations."
          >
            deviation
          </span>
        </Show>
        <Show
          when={
            props.block.nodeId === undefined
              ? undefined
              : props.substitutions?.find((each) => each.summaryNodeId === props.block.nodeId)
          }
          keyed
        >
          {(stretch) => (
            <span
              class="mark mark-dev"
              title={`A summary. It stands in for the messages from ${stretch.fromNodeId} to ${stretch.toNodeId}, which the request does not carry. Read off substitutions on context.assembled.`}
            >
              summary of {stretch.fromNodeId} … {stretch.toNodeId}
            </span>
          )}
        </Show>
        <Show when={props.block.kept}>
          <span
            class="mark mark-origin"
            title="The policy never trims this message when the request runs over budget. A tool declares keepNewestResults, and this is one of its newest results or the message that asked for one."
          >
            kept
          </span>
        </Show>
        <Show when={props.block.cacheBreakpoint}>
          <span
            class="mark mark-cache"
            title="The renderer was told to mark this block as the end of a stretch the provider may cache."
          >
            cache breakpoint
          </span>
        </Show>
        <span
          class="blk-size mono"
          title="Bytes of every string the block puts in the request. The token figure is the recorded estimator's, and it is an estimate."
        >
          {formatExactBytes(props.block.bytes)}
          <Show when={props.block.estimatedTokens !== undefined}>
            {` · ${formatInt(props.block.estimatedTokens ?? 0)} tok est.`}
          </Show>
        </span>
      </header>
      <For each={props.block.parts}>
        {(part) => (
          <div class="blk-part">
            <Show when={partMeta(part) !== '' || part.origin !== undefined}>
              <p class="blk-part-meta mono">
                {partMeta(part)}
                <Show when={part.origin === 'config'}>
                  <span class="mark mark-origin" title="The prompt the agent configured.">
                    from config
                  </span>
                </Show>
                <Show when={part.origin === 'assembly'}>
                  <span
                    class="mark mark-origin"
                    title="Assembly added this: the skill catalog, the date line, or the notice on reading slot content and tool results."
                  >
                    added by assembly
                  </span>
                </Show>
                <Show when={part.kind === 'data' && props.drifted.has(part.source ?? '')}>
                  <span
                    class="mark mark-dev"
                    title="The record says this member's source had changed when the step ran. See deviations."
                  >
                    drifted
                  </span>
                </Show>
              </p>
            </Show>
            <Exact text={part.text} />
          </div>
        )}
      </For>
      <Show
        when={props.block.reasoning}
        keyed
        fallback={
          <Show when={props.block.reasoningBytes !== undefined}>
            <p class="blk-part-meta mono">
              stored reasoning · {formatExactBytes(props.block.reasoningBytes ?? 0)} · its text is
              not in this rebuild
            </p>
          </Show>
        }
      >
        {(reasoning) => (
          <div class="blk-part">
            <p class="blk-part-meta mono">
              stored reasoning · sent back to {reasoning.provider} ·{' '}
              {formatExactBytes(reasoning.content.bytes)} · tagged{' '}
              {reasoning.content.tags.join(', ') || 'none'}
            </p>
            <ExactParts parts={[reasoning.content]} />
          </div>
        )}
      </Show>
    </article>
  )
}

/** A bar as wide as the request's blocks, one segment per block, coloured by region. */
function SizeBar(props: { readonly blocks: readonly RequestBlock[] }) {
  const total = () => props.blocks.reduce((sum, block) => sum + block.bytes, 0)
  const regions = (['system', 'slots', 'transcript', 'notes'] as const).map((region) => ({
    region,
    blocks: () => props.blocks.filter((block) => block.region === region),
  }))
  return (
    <div class="sizebar-wrap">
      <div class="sizebar" aria-hidden="true">
        <For each={props.blocks}>
          {(block, at) => (
            <span
              class={`sizebar-seg sizebar-${block.region}`}
              style={{ 'flex-grow': String(Math.max(block.bytes, 1)) }}
              title={`${at() + 1} · ${block.region} · ${block.role} · ${formatExactBytes(block.bytes)}`}
            />
          )}
        </For>
      </div>
      <p class="sizebar-legend mono">
        <For each={regions}>
          {(each) => {
            const bytes = () => each.blocks().reduce((sum, block) => sum + block.bytes, 0)
            return (
              <Show when={each.blocks().length > 0}>
                <span class="sizebar-key">
                  <span class={`sizebar-dot sizebar-${each.region}`} />
                  {each.region} {formatExactBytes(bytes())} · {formatShare(bytes(), total())}
                </span>
              </Show>
            )
          }}
        </For>
      </p>
    </div>
  )
}

/** One deviation as recorded: its kind, then every other field it carries. */
function deviationRest(deviation: StepRecord['deviations'][number]): string {
  const { kind: _kind, ...rest } = deviation
  return Object.keys(rest).length === 0 ? '' : JSON.stringify(rest)
}

/**
 * The notes a guardrail's retry added to the end of the request, read off the
 * record. A rebuilt request shows them as its `notes` block. This shows them
 * when the request could not be rebuilt, because the record states them in
 * full either way.
 */
export function GuardrailNotes(props: { readonly record: StepRecord }) {
  return (
    <Show when={props.record.guardrailNotes} keyed>
      {(notes) => (
        <div class="req-group">
          <p class="mono req-group-title">
            guardrail notes · {notes.length}
            <span class="dim"> · the last user block, as sent</span>
          </p>
          <For each={notes}>
            {(note) => (
              <>
                <p class="micro-label">{note.guardrailId}</p>
                <Exact text={note.text} />
              </>
            )}
          </For>
        </div>
      )}
    </Show>
  )
}

function Deviations(props: { readonly record: StepRecord }) {
  return (
    <div class="req-group">
      <p class="mono req-group-title">
        deviations · {props.record.deviations.length}
        <span class="dim"> · contextIntegrity {props.record.contextIntegrity}</span>
      </p>
      <Show
        when={props.record.deviations.length > 0}
        fallback={
          <p class="rail-hint">
            None. Assembly did nothing here that the conversation tree does not imply.
          </p>
        }
      >
        <For each={props.record.deviations}>
          {(deviation) => (
            <p class="req-deviation mono">
              <span class="mark mark-dev">{deviation.kind}</span> {deviationRest(deviation)}
            </p>
          )}
        </For>
      </Show>
    </div>
  )
}

/** A recorded list of versions on one line. A list the step did not record says so. */
function list(values: readonly string[] | undefined): string {
  return values === undefined ? 'not recorded' : values.length === 0 ? 'none' : values.join(', ')
}

/** The recorded settings a request was built with, one line per field. */
export function settingRows(
  record: StepRecord,
): readonly { readonly label: string; readonly value: string }[] {
  const rows: { label: string; value: string }[] = [
    { label: 'model', value: record.model },
    { label: 'providerId', value: record.providerId },
  ]
  const { providerOptions, ...shared } = record.modelSettings
  for (const [key, value] of Object.entries(shared)) {
    rows.push({
      label: `modelSettings.${key}`,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })
  }
  // One row per provider, because a renderer sends only its own provider's.
  for (const [providerId, options] of Object.entries(providerOptions ?? {})) {
    const sent = providerId === record.providerId
    rows.push({
      label: `modelSettings.providerOptions.${providerId}`,
      value: `${JSON.stringify(options)}${sent ? '' : ` (not sent: this step used ${record.providerId})`}`,
    })
  }
  rows.push({
    label: 'toolChoice',
    value: record.toolChoice === undefined ? 'not set' : JSON.stringify(record.toolChoice),
  })
  if (record.replySchema !== undefined) {
    rows.push({ label: 'replySchema', value: JSON.stringify(record.replySchema) })
  }
  rows.push(
    { label: 'assemblyPolicy', value: record.assemblyPolicy },
    { label: 'rendererVersion', value: record.rendererVersion },
    { label: 'budgetEstimatorVersion', value: record.budgetEstimatorVersion },
  )
  if (record.systemPromptVersion !== undefined) {
    rows.push({ label: 'systemPromptVersion', value: record.systemPromptVersion })
  }
  rows.push(
    { label: 'includeDate', value: String(record.includeDate) },
    { label: 'dataNotice', value: String(record.dataNotice) },
    { label: 'slotBlockPosition', value: record.slotBlockPosition },
    { label: 'contextIntegrity', value: record.contextIntegrity },
  )
  if (record.cacheBreakpoint !== undefined) {
    rows.push({ label: 'cacheBreakpoint', value: JSON.stringify(record.cacheBreakpoint) })
  }
  rows.push(
    { label: 'reducerVersion', value: record.reducerVersion },
    { label: 'resolverVersions', value: list(record.resolverVersions) },
    { label: 'memberRendererVersions', value: list(record.memberRendererVersions) },
    { label: 'toolSchemaVersions', value: list(record.toolSchemaVersions) },
    { label: 'slotOrderingVersions', value: list(record.slotOrderingVersions) },
    {
      label: 'proposalHookVersions',
      value:
        record.proposalHookVersions === undefined
          ? 'none'
          : JSON.stringify(record.proposalHookVersions),
    },
    { label: 'placementPolicy', value: record.placementPolicy },
    { label: 'restatementSteps', value: JSON.stringify(record.restatementSteps) },
    { label: 'includeInterrupted', value: String(record.includeInterrupted) },
    { label: 'rngSeed', value: record.rngSeed ?? 'not set' },
    {
      label: 'skills',
      value: record.skills === undefined ? 'none' : JSON.stringify(record.skills),
    },
    {
      label: 'substitutions',
      value: record.substitutions.length === 0 ? 'none' : JSON.stringify(record.substitutions),
    },
  )
  rows.push(
    { label: 'headNodeId', value: record.headNodeId },
    { label: 'assembledAt', value: new Date(record.assembledAt).toISOString() },
    { label: 'renderedHash', value: record.renderedHash },
  )
  return rows
}

function Settings(props: { readonly record: StepRecord }) {
  return (
    <details class="ctx-fold">
      <summary class="mono">settings · read off context.assembled</summary>
      <For each={settingRows(props.record)}>
        {(row) => <Fact label={row.label}>{row.value}</Fact>}
      </For>
    </details>
  )
}

/** The slot sources the record says had changed when the step ran. */
function driftedSources(record: StepRecord): ReadonlySet<string> {
  const sources = new Set<string>()
  for (const deviation of record.deviations) {
    if (deviation.kind !== 'slot-member-drifted') continue
    const source = deviation['key'] ?? deviation['slot']
    if (typeof source === 'string') sources.add(source)
  }
  return sources
}

/** Base64 runs this long or longer are file bytes, not words anyone reads. */
const LONG_BASE64 = 200
const BASE64_RUN = /^(data:[^;,]+;base64,)?([A-Za-z0-9+/]+={0,2})$/

/**
 * A string value as the laid-out view shows it. A long run of base64, bare or
 * in a data URL, becomes a marker with its size, because a photo's bytes would
 * bury the rest of the request. The exact bytes view still holds every byte.
 */
function readable(value: unknown): unknown {
  if (typeof value !== 'string' || value.length < LONG_BASE64) return value
  const match = BASE64_RUN.exec(value)
  if (match === null) return value
  const encoded = match[2] ?? ''
  const size = Math.floor((encoded.length * 3) / 4) - (encoded.match(/=+$/)?.[0].length ?? 0)
  return `${match[1] ?? ''}[base64, ${formatExactBytes(size)}: see exact bytes]`
}

/**
 * A request body as JSON laid out to read, or as it stands when it is not
 * JSON. File bytes show as markers.
 */
export function laidOut(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), (_key, value: unknown) => readable(value), 2)
  } catch {
    return body
  }
}

/** Text cut at every place the search matched, so the matches can be marked. */
function cutAtMatches(text: string, query: string): readonly { text: string; hit: boolean }[] {
  if (query === '') return [{ text, hit: false }]
  const pieces: { text: string; hit: boolean }[] = []
  const lower = text.toLowerCase()
  const wanted = query.toLowerCase()
  let from = 0
  for (;;) {
    const at = lower.indexOf(wanted, from)
    if (at < 0) break
    if (at > from) pieces.push({ text: text.slice(from, at), hit: false })
    pieces.push({ text: text.slice(at, at + query.length), hit: true })
    from = at + query.length
  }
  if (from < text.length) pieces.push({ text: text.slice(from), hit: false })
  return pieces
}

/** The request body: laid out to read or exactly as sent, with a search and a copy. */
function Body(props: { readonly request: RebuiltRequest }) {
  const [exact, setExact] = createSignal(false)
  const [query, setQuery] = createSignal('')
  const text = createMemo(() => (exact() ? props.request.body : laidOut(props.request.body)))
  const pieces = createMemo(() => cutAtMatches(text(), query()))
  const hits = () => pieces().filter((piece) => piece.hit).length
  const bytes = () => new TextEncoder().encode(props.request.body).byteLength
  return (
    <>
      <div class="ctx-request-bar">
        <span class="seg" role="group" aria-label="How the body is shown">
          <button type="button" classList={{ on: !exact() }} onClick={() => setExact(false)}>
            laid out
          </button>
          <button type="button" classList={{ on: exact() }} onClick={() => setExact(true)}>
            exact bytes
          </button>
        </span>
        <input
          class="req-search"
          type="search"
          placeholder="search the body"
          aria-label="Search the request body"
          value={query()}
          onInput={(input) => setQuery(input.currentTarget.value)}
        />
        <Show when={query() !== ''}>
          <span class="mono dim">
            {formatInt(hits())} {hits() === 1 ? 'match' : 'matches'}
          </span>
        </Show>
        <span class="mono dim req-bytes">{formatExactBytes(bytes())}</span>
        <CopyButton text={props.request.body} label="Copy the request body, exactly as sent" />
      </div>
      <pre class="ctx-request mono">
        <For each={pieces()}>
          {(piece) => (piece.hit ? <mark>{piece.text}</mark> : <>{piece.text}</>)}
        </For>
      </pre>
      <Fact
        label="renderedHash"
        hint="The hash context.assembled recorded for the bytes that were sent."
      >
        {props.request.record.renderedHash}
      </Fact>
      <Show when={props.request.status === 'mismatch' ? props.request : undefined} keyed>
        {(mismatch) => (
          <Fact label="rebuilt hash" hint="The hash of the body shown here.">
            {'rebuiltHash' in mismatch ? mismatch.rebuiltHash : ''}
          </Fact>
        )}
      </Show>
    </>
  )
}

export function RequestTab(props: {
  readonly conversationId: string
  readonly runId: string
  readonly stepIndex: number
  readonly request: StepRequest | undefined
  readonly loading: boolean
  readonly error: unknown
  /** What the record alone says the call was sent, for when nothing was rebuilt. */
  readonly context: Context
  readonly slots: StepSlots | undefined
  /** The size of the request body, off `model.request.started`. */
  readonly renderedBytes: number | undefined
  readonly onInspect: (thing: Thing) => void
}) {
  const [view, setView] = createSignal<'parts' | 'body'>('parts')
  const rebuilt = createMemo((): RebuiltRequest | undefined => {
    const request = props.request
    return request !== undefined && 'body' in request ? request : undefined
  })
  const record = () => props.request?.record
  return (
    <div class="tab-body">
      <Switch>
        <Match when={props.request === undefined && props.loading}>
          <p class="rail-hint">Rebuilding the request…</p>
        </Match>
        <Match when={props.request === undefined && props.error !== undefined}>
          <Callout kind="note">
            {isNotConfigured(props.error)
              ? 'The server has no renderer, so it cannot rebuild the request.'
              : `The request could not be rebuilt: ${errorMessage(props.error)}.`}{' '}
            What follows is read from the record alone.
          </Callout>
        </Match>
        <Match when={props.request?.status === 'match'}>
          <p class="rebuilt-line">
            <Badge kind="match">match</Badge>
            <span>
              Rebuilt from the record. Its hash is the recorded <code>renderedHash</code>, so this
              is byte for byte what was sent.
            </span>
          </p>
        </Match>
        <Match when={props.request?.status === 'mismatch' ? props.request : undefined} keyed>
          {(mismatch) => (
            <Callout kind="bad">
              <Badge kind="mismatch">mismatch</Badge> This rebuild does not have the recorded hash,
              so the model was sent something else. What follows is the rebuild.
              <span class="mono callout-detail">
                recorded {'recordedHash' in mismatch ? mismatch.recordedHash : ''}
                <br />
                rebuilt {'rebuiltHash' in mismatch ? mismatch.rebuiltHash : ''}
              </span>
            </Callout>
          )}
        </Match>
        <Match
          when={
            props.request !== undefined && !('body' in props.request) ? props.request : undefined
          }
          keyed
        >
          {(missing) => (
            <Callout kind="warn">
              <Badge kind={missing.status}>{missing.status}</Badge> The request could not be
              rebuilt: {'reason' in missing ? missing.reason : ''}. What follows is read from the
              record alone.
            </Callout>
          )}
        </Match>
      </Switch>

      <Show
        when={rebuilt()}
        keyed
        fallback={
          <Show when={!(props.request === undefined && props.loading)}>
            <AsConfigured
              context={props.context}
              slots={props.slots}
              systemBlock={
                props.request !== undefined && 'systemBlock' in props.request
                  ? props.request.systemBlock
                  : undefined
              }
              onInspect={props.onInspect}
            />
            <Show when={record()} keyed>
              {(found) => (
                <>
                  <GuardrailNotes record={found} />
                  <Deviations record={found} />
                  <Settings record={found} />
                </>
              )}
            </Show>
          </Show>
        }
      >
        {(request) => (
          <>
            <div class="ctx-request-bar">
              <span class="seg" role="group" aria-label="How the request is shown">
                <button
                  type="button"
                  classList={{ on: view() === 'parts' }}
                  onClick={() => setView('parts')}
                >
                  parts
                </button>
                <button
                  type="button"
                  classList={{ on: view() === 'body' }}
                  onClick={() => setView('body')}
                >
                  body
                </button>
              </span>
              <span class="mono dim">
                {request.blocks.length} {request.blocks.length === 1 ? 'block' : 'blocks'}
                {' · '}
                {request.tools.length} {request.tools.length === 1 ? 'tool' : 'tools'}
                <Show when={props.renderedBytes !== undefined}>
                  {` · renderedBytes ${formatExactBytes(props.renderedBytes ?? 0)}`}
                </Show>
              </span>
            </div>
            <Show when={view() === 'parts'} fallback={<Body request={request} />}>
              <SizeBar blocks={request.blocks} />
              <For each={request.blocks}>
                {(block, at) => (
                  <Block
                    block={block}
                    index={at()}
                    drifted={driftedSources(request.record)}
                    substitutions={request.record.substitutions}
                    onInspect={props.onInspect}
                  />
                )}
              </For>
              <ToolsOffered tools={request.tools} held={request.heldTools ?? []} />
              <Deviations record={request.record} />
              <Settings record={request.record} />
            </Show>
          </>
        )}
      </Show>

      <CliFoot
        command={`whorl runs request ${props.runId} --step ${props.stepIndex} --conversation ${props.conversationId}`}
      />
    </div>
  )
}
