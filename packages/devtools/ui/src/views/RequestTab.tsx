/**
 * The Request section of a model call: what, exactly, was sent to the model.
 *
 * The record keeps a hash of the request and not the request. So the server
 * rebuilds the request from the record and compares hashes, and this section
 * says which of three things happened. A rebuild whose hash matches is the bytes
 * that were sent. A rebuild whose hash differs is shown under a warning,
 * because the model was sent something else. When nothing could be rebuilt,
 * it shows what the record alone holds and marks it `as configured`. The
 * system prompt is the exception. It never reads a slot's text, so the
 * server rebuilds it from the record and it shows exactly.
 *
 * A rebuilt request reads two ways. "Parts" lists the blocks the request was
 * rendered from, in order, each with its text and size. A line among them says
 * where Whorl left something out, with the messages it left out behind it.
 * "Body" is the request body itself.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTreeView,
  RequestBlock,
  RequestPart,
  SlotMemberView,
  StepRecord,
  StepRequest,
  StepSlots,
} from '../../../dist/advanced.js'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { Payload } from '../components/Payload.jsx'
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
import { deviationReason, deviationWords, isNotable, type Deviation } from '../row-words.js'
import { Callout, CliFoot, Exact } from './pieces.jsx'
import { Fact } from './RunSections.jsx'

type Node = ConversationTreeView['nodes'][number]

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
  readonly record: StepRecord | undefined
  readonly nodes: readonly Node[]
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
            <Block block={block} index={0} drifted={new Set()} open onInspect={props.onInspect} />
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
      <LeftOutAt at="top" record={props.record} nodes={props.nodes} />
      <ToolsOffered tools={props.context.tools ?? []} />
      <LeftOutAt at="slots" record={props.record} nodes={props.nodes} />
      <Show when={before()} keyed>
        {(step) => <SlotBlock step={step} side="before" />}
      </Show>
      <LeftOutAt at="messages" record={props.record} nodes={props.nodes} />
      <For
        each={props.context.messages}
        fallback={<p class="rail-hint">The conversation held no message yet.</p>}
      >
        {(message) => <MessageText node={message.node} />}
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
  if (part.kind === 'tool-call') return `asked for ${part.name ?? ''} · ${part.toolCallId ?? ''}`
  if (part.kind === 'tool-result') {
    return `answer to ${part.toolCallId ?? ''}${part.isError === true ? ' · marked as an error' : ''}`
  }
  if (part.kind === 'data') return `slot · ${part.source ?? ''} · ${part.trust ?? ''}`
  if (part.kind === 'media') return `media${part.name === undefined ? '' : ` · ${part.name}`}`
  return ''
}

/** What a block of the request is, in a reader's words. */
export function blockName(block: RequestBlock): string {
  if (block.region === 'system') return 'system prompt'
  if (block.region === 'slots') {
    const sources = [...new Set(block.parts.flatMap((part) => part.source ?? []))]
    return sources.length === 0 ? 'slots' : `slots · ${sources.join(', ')}`
  }
  if (block.region === 'notes') return 'guardrail note'
  if (block.parts.some((part) => part.kind === 'tool-result')) return 'tool result'
  return block.role === 'assistant' ? 'message · the model' : `message · ${block.role}`
}

/** The start of what a block says, for its line while it is shut. */
function blockPreview(block: RequestBlock): string {
  return block.parts
    .map((part) =>
      part.kind === 'tool-call' ? `asked for ${part.name ?? ''} ${part.text}` : part.text,
    )
    .map((text) => text.slice(0, PREVIEW_CHARS).replaceAll(/\s+/g, ' ').trim())
    .filter((text) => text !== '')
    .join(' · ')
    .slice(0, PREVIEW_CHARS)
}

/** Longer than a line can show, so the screen's width does the cutting. */
const PREVIEW_CHARS = 240

/**
 * One block of the request: where it sits, who speaks, what it weighs, and its
 * full text. It starts as one line, so a long conversation reads as a list.
 */
export function Block(props: {
  readonly block: RequestBlock
  readonly index: number
  readonly drifted: ReadonlySet<string>
  /** The stretches of messages a summary stands in for, off the step's record. */
  readonly substitutions?: StepRecord['substitutions'] | undefined
  /** Whether its text shows from the start. */
  readonly open?: boolean
  readonly onInspect: (thing: Thing) => void
}) {
  return (
    <details class="blk" data-region={props.block.region} open={props.open === true}>
      <summary class="blk-head">
        <span class="blk-n mono">{props.index + 1}</span>
        <span class="blk-name" title={`region ${props.block.region}, role ${props.block.role}`}>
          {blockName(props.block)}
        </span>
        <Show when={props.block.parts.some((part) => props.drifted.has(part.source ?? ''))}>
          <span
            class="mark mark-dev blk-shut-only"
            title="Some of this text had changed since it was added to the slot. The model read the new text."
          >
            ▲ changed since it was added
          </span>
        </Show>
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
            added by Whorl
          </span>
        </Show>
        <Show when={props.block.synthesized}>
          <span
            class="mark mark-dev"
            title="Whorl wrote this tool result itself. The conversation held a tool call nothing had answered, and a model needs a result for each."
          >
            ▲ filled in by Whorl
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
        <span class="blk-preview blk-shut-only">{blockPreview(props.block)}</span>
        <span
          class="blk-size mono"
          title="Bytes of every string the block puts in the request. The token figure is the recorded estimator's, and it is an estimate."
        >
          {formatExactBytes(props.block.bytes)}
          <Show when={props.block.estimatedTokens !== undefined}>
            {` · about ${formatInt(props.block.estimatedTokens ?? 0)} tokens`}
          </Show>
        </span>
      </summary>
      <For each={props.block.parts}>
        {(part) => (
          <div class="blk-part">
            <Show when={partMeta(part) !== '' || part.origin !== undefined}>
              <p class="blk-part-meta mono">
                {partMeta(part)}
                <Show when={part.origin === 'config'}>
                  <span class="mark mark-origin" title="The prompt your agent sets.">
                    your prompt
                  </span>
                </Show>
                <Show when={part.origin === 'assembly'}>
                  <span
                    class="mark mark-origin"
                    title="Whorl added this: the skill catalog, the date line, or the notice on reading slot content and tool results."
                  >
                    added by Whorl
                  </span>
                </Show>
                <Show when={part.kind === 'data' && props.drifted.has(part.source ?? '')}>
                  <span
                    class="mark mark-dev"
                    title="This text had changed since it was added to the slot. The model read the new text."
                  >
                    ▲ changed since it was added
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
            <Payload
              parts={[reasoning.content]}
              label={`kept for ${reasoning.provider}`}
              hint="the model's stored reasoning, sent back to it"
            />
          </div>
        )}
      </Show>
    </details>
  )
}

const REGION_WORDS: Readonly<Record<RequestBlock['region'], string>> = {
  system: 'system prompt',
  slots: 'slots',
  transcript: 'messages',
  notes: 'guardrail notes',
}

/** What the request's bytes went on, by the part of the request. Nothing to say when there is one part. */
function sizeLine(blocks: readonly RequestBlock[]): string {
  const whole = blocks.reduce((sum, block) => sum + block.bytes, 0)
  const regions = [...new Set(blocks.map((block) => block.region))]
  if (regions.length < 2) return ''
  return regions
    .map((region) => {
      const bytes = blocks
        .filter((block) => block.region === region)
        .reduce((sum, block) => sum + block.bytes, 0)
      return `${REGION_WORDS[region]} ${formatShare(bytes, whole)}`
    })
    .join(' · ')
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

/** The words of a message, or of the tool calls it asked for, on as many lines as they take. */
function MessageText(props: { readonly node: Node }) {
  return (
    <div class="ctx-msg">
      <span class="ctx-role mono">{props.node.role}</span>
      <div class="ctx-body">
        <Show when={props.node.parts.length > 0 || props.node.toolCalls === undefined}>
          <Show
            when={textsOf(props.node)}
            keyed
            fallback={<ContentParts parts={props.node.parts} />}
          >
            {(words) => <For each={words}>{(text) => <Exact text={text} class="ctx-text" />}</For>}
          </Show>
        </Show>
        <For each={props.node.toolCalls}>
          {(asked) => <p class="ctx-text mono">{callPreview(asked)}</p>}
        </For>
      </div>
    </div>
  )
}

/**
 * One thing Whorl did to the request that the conversation alone does not
 * explain, at the place it did it. The messages it is about open under it.
 */
function LeftOut(props: { readonly deviation: Deviation; readonly nodes: readonly Node[] }) {
  const [shown, setShown] = createSignal(false)
  const about = createMemo(() => {
    const ids = props.deviation['nodeIds']
    if (!Array.isArray(ids)) return []
    const wanted = new Set(ids.map(String))
    return props.nodes.filter((node) => wanted.has(node.nodeId))
  })
  const estimate = () => props.deviation['estimatedTokens']
  return (
    <div class="left-out" classList={{ quiet: !isNotable(props.deviation) }}>
      <p>
        <span class="left-out-words">
          {isNotable(props.deviation) ? '▲ ' : ''}
          {deviationWords(props.deviation)}
        </span>
        <Show when={deviationReason(props.deviation)} keyed>
          {(reason) => <span class="dim">, {reason}</span>}
        </Show>
        <Show when={typeof estimate() === 'number'}>
          <span class="dim"> · about {formatInt(Number(estimate()))} tokens</span>
        </Show>
        <Show when={about().length > 0}>
          {' '}
          <button type="button" class="link-button" onClick={() => setShown((was) => !was)}>
            {shown() ? 'hide them' : 'show them'}
          </button>
        </Show>
      </p>
      <Show when={shown()}>
        <For each={about()}>{(node) => <MessageText node={node} />}</For>
      </Show>
    </div>
  )
}

/** Where in the request a deviation belongs: beside the slots, in front of the messages, or at the top. */
function placeOf(deviation: Deviation): 'slots' | 'messages' | 'top' {
  if (deviation.kind.startsWith('slot-')) return 'slots'
  if (Array.isArray(deviation['nodeIds']) || typeof deviation['toolCallId'] === 'string') {
    return 'messages'
  }
  return 'top'
}

/** The deviations that belong at one place, in the order Whorl recorded them. */
function LeftOutAt(props: {
  readonly at: 'slots' | 'messages' | 'top'
  readonly record: StepRecord | undefined
  readonly nodes: readonly Node[]
}) {
  return (
    <For each={(props.record?.deviations ?? []).filter((each) => placeOf(each) === props.at)}>
      {(deviation) => <LeftOut deviation={deviation} nodes={props.nodes} />}
    </For>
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
    {
      label: 'deviations',
      value: record.deviations.length === 0 ? 'none' : JSON.stringify(record.deviations),
    },
  )
  return rows
}

function Settings(props: { readonly record: StepRecord }) {
  return (
    <details class="ctx-fold">
      <summary>settings this request was built with</summary>
      <For each={settingRows(props.record)}>
        {(row) => <Fact field={row.label}>{row.value}</Fact>}
      </For>
    </details>
  )
}

/**
 * The block each kind of left-out line goes in front of: the first slot block
 * and the first message. With no slot block, both go in front of the messages.
 */
function spots(blocks: readonly RequestBlock[]): {
  readonly slots: number
  readonly messages: number
} {
  const message = blocks.findIndex((block) => block.region === 'transcript')
  const messages = message < 0 ? blocks.length - 1 : message
  const slot = blocks.findIndex((block) => block.region === 'slots')
  return { slots: slot < 0 ? messages : slot, messages }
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
        field="renderedHash"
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
  /** The conversation's messages, so the ones a request left out can be read. */
  readonly nodes: readonly Node[]
  readonly onInspect: (thing: Thing) => void
}) {
  const [view, setView] = createSignal<'parts' | 'body'>('parts')
  const [allOpen, setAllOpen] = createSignal(false)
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
              : `The rest could not be read back: ${errorMessage(props.error)}.`}{' '}
            This is only the part the record holds.
          </Callout>
        </Match>
        <Match when={props.request?.status === 'match'}>
          <p class="rail-hint">
            Matches the recorded hash, so this is byte for byte what was sent.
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
              This is only part of the request. The rest could not be read back:{' '}
              {'reason' in missing ? missing.reason : ''}.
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
              record={record()}
              nodes={props.nodes}
              onInspect={props.onInspect}
            />
            <Show when={record()} keyed>
              {(found) => (
                <>
                  <GuardrailNotes record={found} />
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
                {request.blocks.length} {request.blocks.length === 1 ? 'part' : 'parts'}
                <Show when={sizeLine(request.blocks)} keyed>
                  {(line) => ` · ${line}`}
                </Show>
              </span>
              <Show when={view() === 'parts'}>
                <button type="button" class="link-button" onClick={() => setAllOpen((was) => !was)}>
                  {allOpen() ? 'close all' : 'open all'}
                </button>
              </Show>
            </div>
            <Show when={view() === 'parts'} fallback={<Body request={request} />}>
              <LeftOutAt at="top" record={request.record} nodes={props.nodes} />
              <For each={request.blocks}>
                {(block, at) => (
                  <>
                    <Show when={at() === spots(request.blocks).slots}>
                      <LeftOutAt at="slots" record={request.record} nodes={props.nodes} />
                    </Show>
                    <Show when={at() === spots(request.blocks).messages}>
                      <LeftOutAt at="messages" record={request.record} nodes={props.nodes} />
                    </Show>
                    <Block
                      block={block}
                      index={at()}
                      drifted={driftedSources(request.record)}
                      substitutions={request.record.substitutions}
                      open={allOpen()}
                      onInspect={props.onInspect}
                    />
                  </>
                )}
              </For>
              <ToolsOffered tools={request.tools} held={request.heldTools ?? []} />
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
