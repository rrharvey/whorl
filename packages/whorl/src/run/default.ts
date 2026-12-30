/**
 * `whorl/default@8` — the policy a host that writes no code gets.
 *
 * Three regions: the system prompt, the transcript, and the slot blocks. Slot
 * content is state a user or a resolver can write, so it renders as `data`
 * parts in a `user`-role block, each wrapped in a tag that marks it as data and
 * says how far it is trusted. A notice at the end of the system region tells
 * the model what the tags mean. The slots go after the transcript by default,
 * so a slot change leaves everything before it, the part a provider can
 * cache, untouched. `slotBlockPosition: 'before'` puts them between the system
 * prompt and the transcript instead. A slot that declares its own `position`
 * goes on that side whatever the agent's setting, so the slots in front form
 * one block and the slots after form another. A slot may declare its own member
 * renderer, and then that renderer's text is what goes out for its members.
 * A cache marker goes at the end of the front of the payload the next step
 * should render identically, and a second one at the end of the slot block
 * in front of the transcript, when there is one. A tool that declares `keepNewestResults` has
 * that many of its newest results kept through trimming and compaction. An
 * agent that declares skills gets their catalog after the system prompt, and
 * the `<skill>` tag in a `load_skill` result is the only one left unescaped.
 *
 * `decide` walks the path, measures, and works out what to leave out. `render`
 * makes no choices, which is why it lives in a provider package and not here.
 * `replay` reaches the same blocks from what was recorded, running no
 * estimator.
 */

import type { MessageNode, ToolCall } from '../conversation/index.js'
import {
  nodeId,
  toolCallId as toToolCallId,
  type ContentHash,
  type ContentPart,
  type NodeId,
  type ToolCallId,
} from '../events/index.js'
import type { MemberRenderer, RenderableMember, SlotTrust } from '../slots/index.js'
import { parseArguments } from '../tools/execute.js'
import { textHash, utf8Bytes } from './content.js'
import { dataNotice, markData } from './data-marking.js'
import { fileText, refPart } from './media.js'
import {
  calledLoads,
  calledSkillText,
  SKILL_ARGUMENTS_LABEL,
  escapeSkillTags,
  LOAD_SKILL_TOOL,
  skillCatalog,
  skillsHash,
  type SkillCatalogEntry,
} from './skills.js'
import type {
  CacheBreakpoint,
  Deviation,
  RecordedDeviation,
  RenderedSlot,
  Restated,
  Substitution,
} from './events.js'
import { evict, evictionTarget, groupBlocks } from './evict.js'
import {
  AssemblyError,
  type AssemblyInput,
  type AssemblyPolicy,
  type Decision,
  type Estimator,
  type PolicyRecipe,
  type PriorStatement,
  type ResolvedConfig,
} from './policy.js'
import {
  mediaWeight,
  unknownPart,
  type Block,
  type BlockRole,
  type OfferedTool,
  type RenderedMedia,
  type RenderedPart,
} from './render.js'

/**
 * The id the default policy records on every `context.assembled`.
 *
 * @internal
 */
export const DEFAULT_POLICY_ID = 'whorl/default'
/**
 * The default policy's version. It goes up whenever the policy would build a
 * different prompt from the same input.
 *
 * @advanced
 */
export const DEFAULT_POLICY_VERSION = 9

/**
 * No custom reducer is declared, so the recipe records the framework's.
 *
 * @internal
 */
export const FRAMEWORK_REDUCER_VERSION = 'whorl/reducer@1'

/** The only ordering built so far: a slot's members in the order they were added. */
export const FRAMEWORK_SLOT_ORDER_VERSION = 'whorl/slot-order-insertion@1'

/**
 * The fixed tombstone that stands where a secret was.
 *
 * The wording is fixed here rather than left for a host to choose, so it's
 * covered by `renderedHash` the same as everything else in the payload.
 * Changing this exact string later is an `assemblyPolicyVersion` bump.
 *
 * @internal
 */
export function secretTombstone(part: ContentPart): string {
  return `[secret removed: ${part.mediaType}, ${part.bytes} bytes]`
}

/** UTC and no locale, because the bytes have to be the same on every machine. */
function dateLine(assembledAt: number): string {
  return `Current date: ${new Date(assembledAt).toISOString().slice(0, 10)}`
}

function renderPart(part: ContentPart, refContent?: ReadonlyMap<string, Uint8Array>): RenderedPart {
  // The tag check as well as the kind check. `tagAtEmit` turns a secret into a
  // `dropped` part before it reaches the log, so the second case should be
  // unreachable — and a secret rendered verbatim because it took an unexpected
  // route is not a failure this policy is willing to have.
  if (part.kind === 'dropped' || part.tags.includes('secret')) {
    return { kind: 'text', text: secretTombstone(part) }
  }
  if (part.kind === 'inline') {
    return {
      kind: 'text',
      text: part.name === undefined ? part.data : fileText(part.name, part.mediaType, part.data),
    }
  }
  return refPart(part, refContent)
}

/** The text of a part, for the places that need a string rather than a part. */
function partText(part: ContentPart): string {
  const rendered = renderPart(part)
  return rendered.kind === 'text' ? rendered.text : ''
}

/**
 * A tool node becomes one `tool-result` part, not a run of text parts.
 *
 * Providers pair a result to its call by id and take one payload for it, so
 * several parts have to become one string here rather than several blocks
 * there. A node missing its `toolCallId` cannot be paired at all and falls back
 * to plain text — the tree should not produce one, and refusing to render the
 * whole path over it would lose more than it protects.
 *
 * Every result has its skill tags escaped, except a successful `load_skill`
 * result on an agent that declares skills. `skillLoads` names those calls. So
 * a web page a tool fetched cannot pose as a skill, and the notice can tell the
 * model that `<skill>` text comes from the host.
 */
function toolResultParts(
  node: MessageNode,
  skillLoads: ReadonlySet<ToolCallId>,
  refContent: ReadonlyMap<string, Uint8Array> | undefined,
): readonly RenderedPart[] {
  if (node.toolCallId === undefined) {
    return node.parts.map((part) => {
      const rendered = renderPart(part, refContent)
      return rendered.kind === 'text'
        ? { ...rendered, text: escapeSkillTags(rendered.text) }
        : rendered
    })
  }
  const isError = node.isError ?? false
  // Text, and text files, join into the one string. Images and other files
  // travel beside it, in the order the tool returned them.
  let content = ''
  const media: RenderedMedia[] = []
  for (const part of node.parts) {
    const rendered = renderPart(part, refContent)
    if (rendered.kind === 'text') content += rendered.text
    else if (rendered.kind === 'media') media.push(rendered)
  }
  return [
    {
      kind: 'tool-result',
      toolCallId: node.toolCallId,
      content: skillLoads.has(node.toolCallId) && !isError ? content : escapeSkillTags(content),
      isError,
      ...(media.length === 0 ? {} : { media }),
    },
  ]
}

/**
 * The calls on this path whose results may carry a `<skill>` tag: every call to
 * `load_skill`, when the agent declares skills, and none otherwise.
 *
 * Read off the path and the config, both of which a replay has, so a rebuild
 * escapes the same results the original step did.
 */
function skillLoadCalls(nodes: readonly MessageNode[], config: ResolvedConfig): SkillLoads {
  const calls = new Set<ToolCallId>()
  if (config.skills.length === 0) return { declared: false, calls }
  for (const node of nodes) {
    for (const call of node.toolCalls ?? []) {
      if (call.name === LOAD_SKILL_TOOL) calls.add(call.toolCallId)
    }
  }
  return { declared: true, calls }
}

/** Which `<skill>` tags on a path come from the host. */
interface SkillLoads {
  /** Whether the agent declares skills, so the notice tells the model to follow the tag. */
  readonly declared: boolean
  readonly calls: ReadonlySet<ToolCallId>
}

/**
 * The skill a person called with this message, as one text part ahead of
 * their words. An agent that no longer declares any skills has no notice that
 * explains the tag, so the tag is escaped like any other text.
 */
function calledSkillParts(node: MessageNode, declared: boolean): readonly RenderedPart[] {
  const skill = node.skill
  if (skill === undefined) return []
  const content = skill.content === undefined ? undefined : partText(skill.content)
  const text = calledSkillText(skill, content)
  return [{ kind: 'text', text: declared ? text : escapeSkillTags(text) }]
}

/**
 * One part of a message that is not a tool result. When the agent has skills,
 * a skill tag in it is escaped, so nobody can type one and pose as the host.
 * The words typed with a skill call are labeled as its arguments.
 */
function messagePart(
  part: ContentPart,
  skillsDeclared: boolean,
  refContent: ReadonlyMap<string, Uint8Array> | undefined,
  isArguments: boolean,
): RenderedPart {
  const rendered = renderPart(part, refContent)
  if (rendered.kind !== 'text') return rendered
  const text = skillsDeclared ? escapeSkillTags(rendered.text) : rendered.text
  return { ...rendered, text: isArguments ? `${SKILL_ARGUMENTS_LABEL}${text}` : text }
}

/** A call the assistant asked for, as the renderer wants it. */
function toolCallPart(call: ToolCall): RenderedPart {
  return {
    kind: 'tool-call',
    toolCallId: call.toolCallId,
    name: call.name,
    arguments: partText(call.arguments),
  }
}

/**
 * One node, one block.
 *
 * The reasoning block rides along only when it came from the provider being
 * called. A block minted by one provider is meaningless to another, and the
 * omission is not a deviation — the node names its provider and the request
 * names its own, so the decision replays from what is already recorded.
 *
 * `keep` filters the node's tool calls. It is how a dropped unpaired call
 * leaves without the rest of the message leaving with it.
 */
function toBlock(
  node: MessageNode,
  providerId: string,
  keep: (call: ToolCall) => boolean,
  skillLoads: SkillLoads,
  refContent: ReadonlyMap<string, Uint8Array> | undefined,
): Block {
  const parts =
    node.role === 'tool'
      ? toolResultParts(node, skillLoads.calls, refContent)
      : [
          ...calledSkillParts(node, skillLoads.declared),
          ...node.parts.map((part, index) =>
            // Only what the person typed is the arguments. A file sent along
            // is stored by reference, and comes after.
            messagePart(
              part,
              skillLoads.declared,
              refContent,
              node.skill !== undefined && index === 0 && part.kind === 'inline',
            ),
          ),
          ...(node.toolCalls ?? []).filter(keep).map(toolCallPart),
        ]
  const base: Block = { role: node.role satisfies BlockRole, parts, nodeId: node.nodeId }
  if (node.reasoning === undefined || node.reasoning.provider !== providerId) return base
  return { ...base, reasoning: node.reasoning }
}

/**
 * The result that stands where an unanswered call's answer should be.
 *
 * Fixed wording, like the secret tombstone and for the same reason:
 * `renderedHash` covers it, so a host choosing its own text would make two
 * runs of the same path produce different bytes. Changing it is an
 * `assemblyPolicyVersion` bump.
 *
 * @internal
 */
export const UNANSWERED_TOOL_RESULT = '[no result: this call was never answered]'

/**
 * What to do about the calls in this path that no `tool` node answers.
 *
 * `decide` works it out; `replay` reads it back off the recorded deviations.
 * Both then hand it to the same {@link buildTranscript}, which is the whole
 * point — one render path, so what we did and what we say we did cannot drift.
 */
interface UnpairedPlan {
  /** Calls that get a synthesized error result, and the text it carries. */
  readonly synthesized: ReadonlyMap<ToolCallId, string>
  /** Calls struck from the assistant node that asked for them. */
  readonly droppedCalls: ReadonlySet<ToolCallId>
  /** Nodes that left entirely, because dropping their calls left nothing behind. */
  readonly droppedNodes: ReadonlySet<NodeId>
}

/**
 * Decides what happens to every call the path leaves unanswered.
 *
 * The rule: write an error result when the arguments parsed, and drop the
 * call when they did not. A call that reached
 * the tool and got no answer is a question the world answered badly and the
 * model should see that. A call whose arguments never finished streaming was
 * never fully asked, so there is nothing honest to report.
 *
 * Eviction cannot create one of these. `groupBlocks` keeps a call and its
 * result in one group, so a result never leaves without its call.
 */
function planUnpaired(nodes: readonly MessageNode[]): {
  readonly plan: UnpairedPlan
  readonly deviations: readonly Deviation[]
} {
  const answered = new Set<ToolCallId>()
  for (const node of nodes) {
    if (node.toolCallId !== undefined) answered.add(node.toolCallId)
  }

  const synthesized = new Map<ToolCallId, string>()
  const droppedCalls = new Set<ToolCallId>()
  const droppedNodes = new Set<NodeId>()
  const deviations: Deviation[] = []

  for (const node of nodes) {
    const calls = node.toolCalls ?? []
    const unpaired = calls.filter((call) => !answered.has(call.toolCallId))
    if (unpaired.length === 0) continue

    const dropped = unpaired.filter((call) => !parseArguments(partText(call.arguments)).ok)
    // The node goes only when nothing of it survives: no text, and every call
    // it asked for is being struck. A node with one good call and one broken
    // one keeps the good one.
    const nodeLeaves = dropped.length === calls.length && node.parts.length === 0
    if (nodeLeaves) droppedNodes.add(node.nodeId)

    for (const call of unpaired) {
      if (dropped.includes(call)) {
        droppedCalls.add(call.toolCallId)
        deviations.push({
          kind: 'unpaired-tool-call:dropped',
          toolCallId: call.toolCallId,
          nodeIds: nodeLeaves ? [node.nodeId] : [],
        })
        continue
      }
      synthesized.set(call.toolCallId, UNANSWERED_TOOL_RESULT)
      deviations.push({
        kind: 'unpaired-tool-call:synthesized',
        toolCallId: call.toolCallId,
        result: UNANSWERED_TOOL_RESULT,
      })
    }
  }

  return { plan: { synthesized, droppedCalls, droppedNodes }, deviations }
}

/**
 * The transcript blocks, with a plan applied.
 *
 * A synthesized result becomes a `tool` block with no `nodeId`, sitting right
 * after the assistant block that asked. No node, because nothing was ever
 * appended to the tree — the record of it is the deviation.
 */
function buildTranscript(
  nodes: readonly MessageNode[],
  providerId: string,
  plan: UnpairedPlan,
  skillLoads: SkillLoads,
  refContent: ReadonlyMap<string, Uint8Array> | undefined,
): readonly Block[] {
  const blocks: Block[] = []
  for (const node of nodes) {
    if (plan.droppedNodes.has(node.nodeId)) continue
    blocks.push(
      toBlock(
        node,
        providerId,
        (call) => !plan.droppedCalls.has(call.toolCallId),
        skillLoads,
        refContent,
      ),
    )
    for (const call of node.toolCalls ?? []) {
      const result = plan.synthesized.get(call.toolCallId)
      if (result === undefined) continue
      blocks.push({
        role: 'tool',
        parts: [
          { kind: 'tool-result', toolCallId: call.toolCallId, content: result, isError: true },
        ],
      })
    }
  }
  return blocks
}

/**
 * The notice on how to read slot content and tool results, or `undefined` when
 * the host turned it off or there is nothing for it to explain.
 *
 * Which sentences it holds follows from what the agent declared: the trust of
 * every slot, empty or not, and whether the step offers a tool. It never
 * follows from which slots hold members right now. So the system region reads
 * the same on every step, and a slot filling up never costs the cached front
 * of the payload.
 */
function noticeLine(input: SystemRegionInput, config: ResolvedConfig): string | undefined {
  if (!config.dataNotice) return undefined
  return dataNotice({
    externalData: input.slots.some((slot) => slot.trust !== 'host'),
    hostData: input.slots.some((slot) => slot.trust === 'host'),
    toolResults: config.tools.length > 0,
    skills: config.skills.length > 0,
  })
}

/**
 * What the system region reads from a step's input: the clock for the date
 * line, and each declared slot's trust for the notice. A slot's members never
 * reach the system region.
 *
 * @advanced
 */
export interface SystemRegionInput {
  readonly assembledAt: number
  readonly slots: readonly { readonly trust?: SlotTrust }[]
}

/**
 * The system prompt, the skill catalog, the date line, and the notice, in that
 * order.
 *
 * The catalog sits right after the prompt because it reads as part of it: what
 * this agent can load, in the agent's own system text. Like the notice, it
 * follows only from what the agent declared, so it is the same on every step.
 *
 * Exported so a reader can show the system region of a step it cannot rebuild
 * in full. None of it depends on what a slot holds, so a `context.assembled`
 * record whose slot text can no longer be read still gives the exact text.
 *
 * @advanced
 */
export function systemRegion(input: SystemRegionInput, config: ResolvedConfig): readonly Block[] {
  const lines: string[] = []
  if (config.systemPrompt !== undefined) lines.push(config.systemPrompt.text)
  const catalog = skillCatalog(config.skills)
  if (catalog !== undefined) lines.push(catalog)
  if (config.includeDate) lines.push(dateLine(input.assembledAt))
  const notice = noticeLine(input, config)
  if (notice !== undefined) lines.push(notice)
  if (lines.length === 0) return []
  return [{ role: 'system', parts: lines.map((text) => ({ kind: 'text', text }) as const) }]
}

/**
 * Whether this member's text comes from the slot's renderer at all.
 *
 * A secret never does. A part already dropped, or tagged `secret`, becomes the
 * same fixed tombstone it would without a renderer — handing one to host code
 * this policy cannot see inside would be a way for a secret to leave, and
 * adding a rendering hook is not a good enough reason to open one.
 *
 * Neither does a `ref` part, which is a pointer rather than content. A resolver
 * handing one back is a bug, and it should fail the same loud way whether the
 * slot declares a renderer or not.
 */
function goesToRenderer(member: RenderableMember): boolean {
  return member.content.kind === 'inline' && !member.content.tags.includes('secret')
}

/**
 * The text for one slot member: the slot's own renderer if it declares one and
 * the member is one the renderer gets, otherwise the member's content as it
 * stands.
 *
 * The renderer is handed a fresh object holding the key and the content and
 * nothing else, which is what its declaration promises it. Passing the member
 * we hold would also hand over the pin, the resolver version, and whether the
 * content drifted — things a renderer reading them would put in the payload
 * with nothing in the record to say it did.
 *
 * Exported so a reader can show a member the way the model was shown it. The
 * dev tools call it to print a slot member's text beside the messages.
 *
 * @advanced
 */
export function slotMemberText(
  member: RenderableMember,
  renderer: MemberRenderer | undefined,
): string {
  if (renderer === undefined || !goesToRenderer(member)) return partText(member.content)
  return renderer.render({
    ...(member.key === undefined ? {} : { key: member.key }),
    content: member.content,
  })
}

/**
 * The slot block: one `data` part per member of every declared slot. Empty
 * slots and a run with no slots at all produce no block.
 *
 * One part per member, not one per slot, so each member gets its own tag and
 * the model can tell where one ends. A slot holding twenty files joined into
 * one tag is a wall of text with nothing saying which file is which.
 *
 * The block's role is `user`, not `system`. Slot content can be written by a
 * user or read from a file, so it must reach the model marked as data to read
 * rather than instructions to follow. Each member is wrapped here, in the tag
 * its slot's trust calls for, with anything that would forge a tag escaped.
 * The renderer sends that text as it stands.
 *
 * A slot that declares its own member renderer gets that renderer's text in
 * place of the member's content. It runs right here, inside a synchronous
 * `decide`, which is why the declaration cannot hand us an async one.
 */
function slotRegion(input: AssemblyInput, config: ResolvedConfig): SlotBlocks {
  const front: RenderedPart[] = []
  const back: RenderedPart[] = []
  for (const slot of input.slots) {
    const renderer = slot.memberRenderer
    const trust = slot.trust ?? 'external'
    const parts = (slot.position ?? config.slotBlockPosition) === 'before' ? front : back
    for (const member of slot.members) {
      const source = member.key ?? slot.slot
      parts.push({
        kind: 'data',
        source,
        trust,
        text: markData(source, slotMemberText(member, renderer), trust),
      })
    }
  }
  return {
    front: front.length === 0 ? [] : [{ role: 'user', parts: front }],
    back: back.length === 0 ? [] : [{ role: 'user', parts: back }],
  }
}

/**
 * The slot blocks on each side of the transcript. Each holds at most one
 * block, and none when no slot on that side has a member.
 */
interface SlotBlocks {
  readonly front: readonly Block[]
  readonly back: readonly Block[]
}

/** The blocks the cache markers sit on, and the way the record names the last one. */
interface Breakpoints {
  readonly recorded: CacheBreakpoint
  readonly blocks: readonly Block[]
}

/**
 * Where the cache markers go.
 *
 * The answer comes from the layout, not from a fixed position, and it is a bet
 * that slot content holds still from one step to the next. Slot content
 * usually does: a user's settings or an open file changes far less often than
 * the transcript grows.
 *
 * With the slot block after the transcript and nothing evicted, next step's
 * payload is this one with new nodes added on the end. So one marker goes on
 * the last transcript block, and the slot block after it is the only part
 * sent at full price.
 *
 * With a slot block in front of the transcript, two markers go out: one at
 * the end of that slot block and one on the last transcript block. When the
 * slots match the previous step, the provider reads everything through the
 * transcript from its cache. When they changed, the transcript part misses,
 * and the marker on the slot block still lets the provider find the system
 * prompt in its cache. A host whose slots change on most steps should keep
 * the slot block after the transcript, where a change costs the slot block
 * alone.
 *
 * Slots can sit on both sides at once. Those that hold still go in front and
 * those that change go after, so a change costs only the block after the
 * transcript and the one in front stays cached with the transcript.
 *
 * Eviction trimming the front of the transcript this step rewrites what the
 * transcript marker would cover, so then only the regions in front of the
 * transcript get a marker: the slot block in front if there is one, otherwise
 * the system prompt.
 *
 * A slot block with no members renders nothing. So an agent whose slots are
 * all empty gets the same markers under either position.
 *
 * The transcript marker goes on the last block *that came from a node*,
 * because the record names the position by node id. A synthesized tool result
 * has no node, so the marker goes in front of it and the record still says
 * exactly where.
 *
 * Nothing to cache, meaning no system prompt, no slot block and no transcript,
 * means no marker at all. Whether the prefix is big enough to be worth caching
 * is the provider's business. This only says where volatility starts.
 */
function findBreakpoints(
  system: readonly Block[],
  transcript: readonly Block[],
  slots: SlotBlocks,
  evicted: boolean,
): Breakpoints | undefined {
  const front = slots.front.at(-1)
  const last = evicted
    ? undefined
    : transcript.findLast((candidate) => candidate.nodeId !== undefined)
  if (last?.nodeId !== undefined) {
    return {
      recorded: { region: 'transcript', nodeId: last.nodeId },
      blocks: front === undefined ? [last] : [front, last],
    }
  }
  if (front !== undefined) return { recorded: { region: 'slots' }, blocks: [front] }
  const prompt = system.at(-1)
  return prompt === undefined ? undefined : { recorded: { region: 'system' }, blocks: [prompt] }
}

/**
 * The regions in their final order, with the cache breakpoints marked: the
 * system prompt, the slots in front, the transcript, then the slots after.
 *
 * One function, called by both `decide` and `replay`, for the same reason
 * `buildTranscript` is shared: two copies of the order would be two things to
 * keep in step, and a payload that replays in a different order than it was
 * sent is exactly what the recorded deviations exist to rule out. The
 * markers are placed here too, so the order and the marks cannot disagree.
 */
function layout(
  system: readonly Block[],
  transcript: readonly Block[],
  slots: SlotBlocks,
  breakpoints: readonly Block[],
): readonly Block[] {
  const ordered = [...system, ...slots.front, ...transcript, ...slots.back]
  // `ordered` is a fresh array, so this replaces entries of ours rather than
  // touching blocks anyone else is holding.
  for (const breakpoint of breakpoints) {
    const at = ordered.indexOf(breakpoint)
    const marked = ordered[at]
    if (marked !== undefined) ordered[at] = { ...marked, cacheBreakpoint: true }
  }
  return ordered
}

/**
 * The nodes that are in play, before anything is rendered.
 *
 * `interrupted` nodes are excluded unless the host asked for them, and the
 * exclusion is not recorded. A reader has the flag on the node and the policy
 * version, so replaying the decision needs nothing else.
 */
function inPlay(input: AssemblyInput, config: ResolvedConfig): readonly MessageNode[] {
  return input.path.filter((node) => config.includeInterrupted || node.interrupted !== true)
}

/**
 * Substitutes a summary node for the range of nodes it replaces — node
 * level, before anything downstream runs. `planUnpaired`, `buildTranscript`,
 * `groupBlocks`, and `evict` all then see the spliced path exactly as if the
 * summary node had always been there and the range it replaced never
 * existed on it.
 *
 * A substitution only takes effect when its whole shape is actually present
 * in `nodes`: `fromNodeId` and `toNodeId` both name a node here with
 * `fromNodeId` at or before `toNodeId`, and `summaryNodeId` names one too. A
 * substitution this can't find the full shape of is dropped rather than
 * guessed at — the caller (`resolveActiveSubstitutions`) already checked
 * `toNodeId` against the tree, but the node it names can still fall outside
 * `nodes` here, most commonly because `includeInterrupted` excluded it.
 *
 * The summary node's own later position in `nodes` — wherever the tree
 * actually put it, typically well after `toNodeId` since it becomes the new
 * head once it's produced — is skipped too. It renders exactly once, at the
 * substitution's position, never twice.
 */
function spliceSubstitutions(
  nodes: readonly MessageNode[],
  substitutions: readonly Substitution[],
  kept: ReadonlySet<NodeId> = new Set(),
): {
  readonly nodes: readonly MessageNode[]
  readonly applied: readonly Substitution[]
  readonly keptThrough: readonly NodeId[]
} {
  if (substitutions.length === 0) return { nodes, applied: [], keptThrough: [] }

  const indexOf = new Map(nodes.map((node, index) => [node.nodeId, index]))
  const byNodeId = new Map(nodes.map((node) => [node.nodeId, node]))

  const insertAt = new Map<number, Substitution>()
  const skip = new Set<number>()
  const applied: Substitution[] = []
  for (const substitution of substitutions) {
    const fromIndex = indexOf.get(substitution.fromNodeId)
    const toIndex = indexOf.get(substitution.toNodeId)
    if (fromIndex === undefined || toIndex === undefined || fromIndex > toIndex) continue
    if (!byNodeId.has(substitution.summaryNodeId)) continue

    applied.push(substitution)
    insertAt.set(fromIndex, substitution)
    for (let i = fromIndex; i <= toIndex; i += 1) skip.add(i)
    const summaryIndex = indexOf.get(substitution.summaryNodeId)
    if (summaryIndex !== undefined) skip.add(summaryIndex)
  }
  if (applied.length === 0) return { nodes, applied: [], keptThrough: [] }

  // A kept node inside a summarized range is not lost to the summary. It
  // renders right after the summary, in its own order, so the range's kept
  // results come out as if the summary had stood in for everything else.
  const spliced: MessageNode[] = []
  const keptThrough: NodeId[] = []
  let held: MessageNode[] = []
  for (const [index, node] of nodes.entries()) {
    const substitution = insertAt.get(index)
    if (substitution !== undefined) {
      spliced.push(...held)
      held = []
      const summary = byNodeId.get(substitution.summaryNodeId)
      if (summary !== undefined) spliced.push(summary)
    }
    if (skip.has(index)) {
      if (kept.has(node.nodeId)) {
        held.push(node)
        keptThrough.push(node.nodeId)
      }
      continue
    }
    spliced.push(...held)
    held = []
    spliced.push(node)
  }
  spliced.push(...held)

  return { nodes: spliced, applied, keptThrough }
}

/**
 * The nodes no trimming may drop, because a tool asked to keep its newest
 * results with `keepNewestResults`.
 *
 * Walks the path newest first and counts each tool's successful results. A
 * result within its tool's count is kept. So is the assistant node that made
 * the call, with every other result that node's calls got, because a provider
 * refuses a call that has no result after it. A result with `isError` set
 * takes no place, so a failed load leaves the count for the real ones.
 *
 * A skill a person called counts as a `load_skill` result, and the message it
 * came with is kept the same way.
 *
 * Reads only the path and the declared counts. A rebuild never runs it: the
 * evictions are recorded, and so are the nodes a compaction kept.
 *
 * @advanced
 */
export function keptNodes(
  nodes: readonly MessageNode[],
  keep: ReadonlyMap<string, number>,
): ReadonlySet<NodeId> {
  const kept = new Set<NodeId>()
  if (keep.size === 0) return kept

  const calls = new Map<ToolCallId, { readonly name: string; readonly asker: NodeId }>()
  const answers = new Map<NodeId, NodeId[]>()
  for (const node of nodes) {
    for (const call of node.toolCalls ?? []) {
      calls.set(call.toolCallId, { name: call.name, asker: node.nodeId })
    }
    if (node.role !== 'tool' || node.toolCallId === undefined) continue
    const asker = calls.get(node.toolCallId)?.asker
    if (asker === undefined) continue
    const list = answers.get(asker) ?? []
    list.push(node.nodeId)
    answers.set(asker, list)
  }

  const counted = new Map<string, number>()
  for (const node of nodes.toReversed()) {
    const called = calledLoads(node).length
    const skillLimit = keep.get(LOAD_SKILL_TOOL)
    if (called > 0 && skillLimit !== undefined) {
      const newer = counted.get(LOAD_SKILL_TOOL) ?? 0
      if (newer < skillLimit) kept.add(node.nodeId)
      counted.set(LOAD_SKILL_TOOL, newer + called)
    }
    if (node.role !== 'tool' || node.toolCallId === undefined || node.isError === true) continue
    const call = calls.get(node.toolCallId)
    if (call === undefined) continue
    const limit = keep.get(call.name)
    if (limit === undefined) continue
    const seen = (counted.get(call.name) ?? 0) + 1
    counted.set(call.name, seen)
    if (seen > limit) continue
    kept.add(call.asker)
    for (const answer of answers.get(call.asker) ?? []) kept.add(answer)
  }
  return kept
}

/** What a part weighs, which is every string that ends up in the payload. */
function partBytes(part: RenderedPart): number {
  switch (part.kind) {
    case 'text':
      return utf8Bytes(part.text)
    // The id and the name are bytes too. A dozen calls with long names is real
    // budget, and undercounting is the direction that gets a payload refused.
    case 'tool-call':
      return utf8Bytes(part.toolCallId) + utf8Bytes(part.name) + utf8Bytes(part.arguments)
    case 'tool-result':
      return (
        utf8Bytes(part.toolCallId) +
        utf8Bytes(part.content) +
        (part.media ?? []).reduce((sum, each) => sum + mediaWeight(each), 0)
      )
    // The text already holds the tag around it, so this is every byte the
    // renderer will send for the part.
    case 'data':
      return utf8Bytes(part.text)
    // The base64 text says nothing about what the provider charges, so a
    // media part counts a stand-in instead.
    case 'media':
      return mediaWeight(part)
    default:
      return unknownPart(part)
  }
}

function blockCost(estimator: Estimator, block: Block): number {
  const parts = block.parts.reduce((sum, part) => sum + estimator.measure(partBytes(part)), 0)
  // A ref is measured by the `bytes` it already carries, so a reasoning block
  // held in the blob store never has to be fetched to be counted.
  return block.reasoning === undefined
    ? parts
    : parts + estimator.measure(block.reasoning.block.bytes)
}

/**
 * The hash a restated `systemPrompt` carries, over the configured text and nothing else.
 *
 * @internal
 */
export function systemPromptHash(text: string): ContentHash {
  return textHash(text)
}

/**
 * The hash a restated `tools` carries, over exactly what the record states.
 *
 * `JSON.stringify` writes keys in insertion order, so a reader recomputing this
 * from the recorded statement — a JSON round trip — gets the same bytes.
 *
 * @internal
 */
export function toolsHash(tools: readonly OfferedTool[]): ContentHash {
  return textHash(JSON.stringify(tools))
}

/** The hash a restated `slots` carries, over exactly what the record states. */
export function slotsHash(slots: readonly RenderedSlot[]): ContentHash {
  return textHash(JSON.stringify(slots))
}

/**
 * Full statement or pointer, for one restated field.
 *
 * In full when there is no prior statement on this run, when the value changed,
 * and again every `cadence` steps. The cadence counts from the last full
 * statement rather than from the start of the run, so a change resets it —
 * counting from the start would put a restatement one step after a change that
 * had just stated the value in full.
 */
function restated<T>(
  value: T,
  hash: ContentHash,
  prior: PriorStatement | undefined,
  stepIndex: number,
  cadence: number,
): Restated<T> {
  const inFull =
    prior === undefined || prior.hash !== hash || stepIndex - prior.stepIndex >= cadence
  return inFull ? { value, hash } : { hash: prior.hash, seq: prior.seq }
}

/**
 * The prompt fields. The version rides along either way — it is an
 * explainability input, and a reader should not have to follow the hop to
 * learn which template ran.
 */
function promptFields(input: AssemblyInput, config: ResolvedConfig): Partial<PolicyRecipe> {
  const prompt = config.systemPrompt
  if (prompt === undefined) return {}
  return {
    systemPrompt: restated(
      prompt.text,
      systemPromptHash(prompt.text),
      input.prior?.systemPrompt,
      input.stepIndex,
      config.restatementSteps.systemPrompt,
    ),
    systemPromptVersion: prompt.version,
  }
}

/**
 * The tools, restated: for each declaration, exactly the slice the renderer
 * writes into the request. Recorded so a rebuild needs no registry — and
 * because the hash is over the content, a host that edits a schema without
 * bumping `schemaVersion` still gets a full statement.
 */
function toolFields(input: AssemblyInput, config: ResolvedConfig): Partial<PolicyRecipe> {
  if (config.tools.length === 0) return {}
  const offered = config.tools.map(
    ({ name, description, inputSchema, strict }): OfferedTool => ({
      name,
      description,
      inputSchema,
      // Only when true. A record written before tools could be strict then
      // hashes the same as one written now for the same tools.
      ...(strict === true ? { strict: true } : {}),
    }),
  )
  return {
    tools: restated(
      offered,
      toolsHash(offered),
      input.prior?.tools,
      input.stepIndex,
      config.restatementSteps.tools,
    ),
  }
}

/**
 * The skill catalog, restated. It goes on the system prompt's cadence, because
 * the catalog is part of the system part and changes when the prompt does.
 */
function skillFields(input: AssemblyInput, config: ResolvedConfig): Partial<PolicyRecipe> {
  if (config.skills.length === 0) return {}
  // A skill's held-back tools are stated too, so a reader of the record can
  // tell which tools a step left off and why. Only when there are some, so a
  // catalog with none hashes the same as one written before skills could
  // hold tools back.
  const entries = config.skills.map(
    ({ name, description, tools, calledBy }): SkillCatalogEntry => ({
      name,
      description,
      ...(tools === undefined || tools.length === 0 ? {} : { tools }),
      ...(calledBy === undefined ? {} : { calledBy }),
    }),
  )
  return {
    skills: restated(
      entries,
      skillsHash(entries),
      input.prior?.skills,
      input.stepIndex,
      config.restatementSteps.systemPrompt,
    ),
  }
}

/** The active members of every declared slot, restated the same way `systemPrompt` and `tools` are. */
function slotFields(input: AssemblyInput, config: ResolvedConfig): Partial<PolicyRecipe> {
  if (input.slots.length === 0) return {}
  const rendered: readonly RenderedSlot[] = input.slots.map((slot) => ({
    slot: slot.slot,
    members: slot.members.map((member) => ({
      ...(member.key === undefined ? {} : { key: member.key }),
      member: member.pin,
    })),
    ...(slot.trust === 'host' ? { trust: 'host' as const } : {}),
    // Only where it differs from the agent's setting, so a record from an
    // agent whose slots all sit on one side reads as it did before.
    ...(slot.position === undefined || slot.position === config.slotBlockPosition
      ? {}
      : { position: slot.position }),
  }))
  return {
    slots: restated(
      rendered,
      slotsHash(rendered),
      input.prior?.slots,
      input.stepIndex,
      config.restatementSteps.slots,
    ),
  }
}

/** `id@version` of every resolver a slot actually called this step, deduped and sorted. */
function slotResolverVersions(input: AssemblyInput): readonly string[] {
  const versions = new Set<string>()
  for (const slot of input.slots) {
    for (const member of slot.members) {
      if (member.resolverVersion !== undefined) versions.add(member.resolverVersion)
    }
  }
  return [...versions].toSorted()
}

/**
 * The member renderers that actually wrote text this step.
 *
 * A slot with nothing in it called nobody, so its renderer is not here — the
 * same rule `slotResolverVersions` follows, and the reason a renderer on an
 * empty slot cannot downgrade the record. Nor did a slot holding only secrets:
 * the tombstone that goes out in place of one is the framework's text, not the
 * renderer's. Both use the same test `slotMemberText` does, so what is recorded
 * cannot disagree with what ran.
 */
function renderersThatRan(input: AssemblyInput): readonly MemberRenderer[] {
  return input.slots.flatMap((slot) =>
    slot.memberRenderer === undefined || !slot.members.some(goesToRenderer)
      ? []
      : [slot.memberRenderer],
  )
}

/** `id@version` of every member renderer that ran this step, deduped and sorted. */
function memberRendererVersions(input: AssemblyInput): readonly string[] {
  const versions = new Set(
    renderersThatRan(input).map((renderer) => `${renderer.id}@${renderer.version}`),
  )
  return [...versions].toSorted()
}

/** `slot@version` for every declared slot that has an order applied, so a reader knows which ordering code ran. */
function slotOrderingVersions(input: AssemblyInput): readonly string[] {
  return input.slots.map((slot) => `${slot.slot}@${FRAMEWORK_SLOT_ORDER_VERSION}`)
}

/**
 * One deviation per `ref` member whose resolver output no longer matches
 * what was pinned. The model still sees the fresh content — that already
 * happened in `slotRegion` — this just says, on the record, that it happened.
 */
function slotDriftDeviations(input: AssemblyInput): readonly Deviation[] {
  const deviations: Deviation[] = []
  for (const slot of input.slots) {
    for (const member of slot.members) {
      if (member.drift === undefined) continue
      deviations.push({
        kind: 'slot-member-drifted',
        slot: slot.slot,
        ...(member.key === undefined ? {} : { key: member.key }),
        pinnedHash: member.drift.pinnedHash,
        observedHash: member.drift.observedHash,
      })
    }
  }
  return deviations
}

/**
 * One deviation per slot whose budget kept members out of the prompt. The trim
 * itself happened before this policy ran — `resolveTurnSlots` does it, so a
 * member nobody will see costs no resolver call — and this puts it on the
 * record.
 */
function slotBudgetDeviations(input: AssemblyInput): readonly Deviation[] {
  const deviations: Deviation[] = []
  for (const slot of input.slots) {
    const eviction = slot.budgetEviction
    if (eviction === undefined) continue
    deviations.push({
      kind: 'slot-budget-evicted',
      slot: slot.slot,
      evictedCount: eviction.evictedCount,
      maxMembers: eviction.maxMembers,
    })
  }
  return deviations
}

function recipe(
  input: AssemblyInput,
  config: ResolvedConfig,
  headNodeId: NodeId,
  deviations: readonly Deviation[],
  substitutions: readonly Substitution[],
  breakpoint: CacheBreakpoint | undefined,
): PolicyRecipe {
  // Grouped in the order `ContextAssembledPayload` declares, so the record and
  // the type read the same way.
  return {
    // What was assembled.
    headNodeId,
    substitutions,
    deviations,

    // Where it went.
    model: input.model,
    providerId: input.providerId,
    modelSettings: input.modelSettings,

    // The three restated fields. Spread rather than keys set to undefined:
    // `exactOptionalPropertyTypes` makes "absent" and "present and undefined"
    // different, and the event should not carry a key it has nothing to say
    // about.
    ...promptFields(input, config),
    ...toolFields(input, config),
    ...slotFields(input, config),

    // The tools by name and schema version, on every record.
    toolSchemaVersions: config.tools.map((tool) => `${tool.name}@${tool.schemaVersion}`),
    ...skillFields(input, config),

    // Which code ran.
    assemblyPolicyId: DEFAULT_POLICY_ID,
    assemblyPolicyVersion: DEFAULT_POLICY_VERSION,
    reducerVersion: FRAMEWORK_REDUCER_VERSION,
    resolverVersions: slotResolverVersions(input),
    memberRendererVersions: memberRendererVersions(input),
    budgetEstimatorVersion: config.estimator.version,

    // Declared configuration.
    placementPolicy: config.placementPolicy,
    slotBlockPosition: config.slotBlockPosition,
    slotOrderingVersions: slotOrderingVersions(input),
    restatementSteps: config.restatementSteps,
    includeDate: config.includeDate,
    includeInterrupted: config.includeInterrupted,
    // Only when off. A key that is always `true` would be bytes on every
    // record saying nothing a reader could not get from the policy version.
    ...(config.dataNotice ? {} : { dataNotice: false as const }),

    // What varied when this ran, and the result.
    assembledAt: input.assembledAt,
    // Spread, not a key set to undefined, for the same reason the restated
    // fields are: a step with nothing worth caching should carry no key.
    ...(breakpoint === undefined ? {} : { cacheBreakpoint: breakpoint }),
    // Two ways the bytes sent this step stop being reproducible from what was
    // pinned. A drifted slot member is one: the ref's content moved, so
    // resolving it again gives different text. A member renderer that says it
    // is not reconstructible is the other: it told us up front that running it
    // again may not produce the same text, so the whole step is a snapshot.
    contextIntegrity:
      deviations.some((deviation) => deviation.kind === 'slot-member-drifted') ||
      renderersThatRan(input).some((renderer) => renderer.reconstructible === false)
        ? 'snapshot-only'
        : 'reconstructible',
  }
}

/**
 * Reads `nodeIds` off a recorded deviation, which came from JSON and is
 * `unknown` until checked.
 *
 * An entry that is not a string is skipped rather than throwing. The deviation
 * still says something was evicted, and refusing the whole record over one bad
 * entry loses more than it protects.
 */
function readNodeIds(value: unknown): readonly NodeId[] {
  if (!Array.isArray(value)) return []
  const entries: readonly unknown[] = value
  const ids: NodeId[] = []
  for (const entry of entries) {
    if (typeof entry === 'string' && entry.length > 0) ids.push(nodeId(entry))
  }
  return ids
}

/**
 * Reads a `toolCallId` off a recorded deviation, which came from JSON.
 *
 * Undefined rather than a skip, unlike {@link readNodeIds}. A deviation that
 * cannot name the call it is about says nothing usable, and applying it to no
 * call would silently produce a payload missing a result the run did send.
 */
function readToolCallId(value: unknown): ToolCallId | undefined {
  return typeof value === 'string' && value.length > 0 ? toToolCallId(value) : undefined
}

function headOf(input: AssemblyInput): NodeId {
  const head = input.path.at(-1)
  if (head === undefined) {
    throw new AssemblyError('empty-path', 'there is nothing to assemble: the path is empty')
  }
  return head.nodeId
}

/**
 * Whorl's own assembly policy. It builds the prompt from the system text, the
 * slots and the transcript, and drops old turns to fit the budget.
 *
 * @stable
 */
export const DEFAULT_POLICY: AssemblyPolicy = {
  id: DEFAULT_POLICY_ID,
  version: DEFAULT_POLICY_VERSION,

  decide(input: AssemblyInput, config: ResolvedConfig): Decision {
    const headNodeId = headOf(input)
    const system = systemRegion(input, config)
    const slotBlocks = slotRegion(input, config)
    const cost = (block: Block): number => blockCost(config.estimator, block)
    // The slot blocks are charged with the system prompt, whichever side of the
    // transcript they render on: eviction never takes them either way, so the
    // budget left for the transcript is the same under both positions.
    const fixedCost = [...system, ...slotBlocks.front, ...slotBlocks.back].reduce(
      (sum, block) => sum + cost(block),
      0,
    )

    // Substitutions splice in before anything else touches the path — a
    // compacted range and its summary node are what `planUnpaired`, grouping,
    // and eviction all see from here on, not the original nodes.
    const playing = inPlay(input, config)
    const kept = keptNodes(playing, config.keepNewestResults)
    const { nodes, applied, keptThrough } = spliceSubstitutions(playing, input.substitutions, kept)

    // Unpaired calls are resolved before eviction, not after. Providers refuse
    // a dangling call, and the eviction search must measure what would actually
    // go out — including a synthesized result, which is not free.
    const unpaired = planUnpaired(nodes)

    const result = evict(
      groupBlocks(
        buildTranscript(
          nodes,
          input.providerId,
          unpaired.plan,
          skillLoadCalls(nodes, config),
          input.refContent,
        ),
        cost,
        kept,
      ),
      fixedCost,
      evictionTarget(config.budgetLimit, config.headroom),
    )

    // One deviation for the whole search, carrying every dropped node as a
    // single `nodeIds[]` array, rather than a separate record per node.
    const deviations: readonly Deviation[] = [
      ...slotDriftDeviations(input),
      ...slotBudgetDeviations(input),
      ...unpaired.deviations,
      ...(keptThrough.length === 0
        ? []
        : [{ kind: 'kept-through-compaction' as const, nodeIds: keptThrough }]),
      ...(result.dropped.length === 0
        ? []
        : [
            {
              kind: 'evicted' as const,
              nodeIds: result.dropped.flatMap((group) => group.nodeIds),
              estimatedTokens: result.droppedEstimate,
            },
          ]),
    ]

    // `dropped`, not `overBudget`: a path where everything left is pinned can
    // be over its target with nothing having left, and a transcript nothing
    // left is still a stable front.
    const transcript = result.kept.flatMap((group) => group.blocks)
    const breakpoints = findBreakpoints(system, transcript, slotBlocks, result.dropped.length > 0)

    return {
      blocks: layout(system, transcript, slotBlocks, breakpoints?.blocks ?? []),
      deviations,
      recipe: recipe(input, config, headNodeId, deviations, applied, breakpoints?.recorded),
      overBudget: result.overBudget,
    }
  },

  replay(
    input: AssemblyInput,
    config: ResolvedConfig,
    deviations: readonly RecordedDeviation[],
  ): readonly Block[] {
    headOf(input)
    const evicted = new Set<string>()
    // Whether the search dropped anything, which is what moves the cache
    // breakpoint. It is the presence of the record, not the node ids on it:
    // `decide` writes one exactly when something left.
    let evictionFired = false
    const synthesized = new Map<ToolCallId, string>()
    const droppedCalls = new Set<ToolCallId>()
    const droppedNodes = new Set<NodeId>()
    // Same splice, deterministically, from the substitutions the caller
    // supplies — the recorded `context.assembled.substitutions`, not a fresh
    // discovery. No estimator runs here, same as everywhere else in replay.
    const keptThrough = new Set<NodeId>()
    for (const deviation of deviations) {
      if (deviation.kind !== 'kept-through-compaction') continue
      for (const node of readNodeIds(deviation['nodeIds'])) keptThrough.add(node)
    }
    const { nodes: splicedNodes } = spliceSubstitutions(
      inPlay(input, config),
      input.substitutions,
      keptThrough,
    )

    for (const deviation of deviations) {
      switch (deviation.kind) {
        case 'evicted':
          evictionFired = true
          for (const node of readNodeIds(deviation['nodeIds'])) evicted.add(node)
          continue
        case 'unpaired-tool-call:synthesized': {
          const call = readToolCallId(deviation['toolCallId'])
          const result = deviation['result']
          if (call === undefined || typeof result !== 'string') {
            throw new AssemblyError(
              'unreadable-deviation',
              'an unpaired-tool-call:synthesized record needs a toolCallId and a result',
            )
          }
          // The recorded text, not `UNANSWERED_TOOL_RESULT`. A record written
          // under an older policy version carries the wording that policy used,
          // and rebuilding it with today's wording would produce bytes the run
          // never sent.
          synthesized.set(call, result)
          continue
        }
        case 'unpaired-tool-call:dropped': {
          const call = readToolCallId(deviation['toolCallId'])
          if (call === undefined) {
            throw new AssemblyError(
              'unreadable-deviation',
              'an unpaired-tool-call:dropped record needs a toolCallId',
            )
          }
          droppedCalls.add(call)
          for (const node of readNodeIds(deviation['nodeIds'])) droppedNodes.add(node)
          continue
        }
        case 'slot-member-drifted':
          // Nothing to rebuild from this one — `slotRegion` already renders
          // whatever `input.slots` carries, drifted or not. The record is
          // here so a reader knows the bytes it's looking at drifted, not so
          // replay can do something different because of it.
          continue
        case 'slot-budget-evicted':
          // Nothing to apply. The members that did not fit were left out
          // before this policy ran, by the code that resolves a slot's
          // members, so `input.slots` already holds only the ones that fit.
          // The record is here so a reader knows some were left out.
          continue
        case 'kept-through-compaction':
          // Applied above, before the splice, because it changes which nodes
          // the splice leaves on the path.
          continue
        case 'proposal-hook-skipped':
          // Loop-computed, like the substitutions splice above — a hook
          // running or not never changed the rendered bytes, so there is
          // nothing here to rebuild either.
          continue
        default:
          // A deviation kind this build has never heard of. Not "no
          // deviation", and certainly not a fresh decision — the recorded one
          // already answered a question this build cannot ask again, so all
          // it can do is report that its inputs are unavailable.
          throw new AssemblyError(
            'unknown-deviation',
            `cannot replay a deviation of kind ${deviation.kind}`,
          )
      }
    }

    const system = systemRegion(input, config)
    // Grouped before the filter, because eviction dropped whole groups. A
    // synthesized tool result has no node id of its own, so dropping block by
    // block would keep it once the assistant block that asked for it went —
    // a result with no call in front of it, which providers refuse. Grouping
    // wants a cost per block and adds them up, but replay never reads the
    // total and runs no estimator, so zero is the honest answer here.
    const grouped = groupBlocks(
      buildTranscript(
        splicedNodes,
        input.providerId,
        { synthesized, droppedCalls, droppedNodes },
        skillLoadCalls(splicedNodes, config),
        input.refContent,
      ),
      () => 0,
    )
    const transcript = grouped
      .filter((group) => !group.nodeIds.some((id) => evicted.has(id)))
      .flatMap((group) => group.blocks)
    const slots = slotRegion(input, config)
    const breakpoints = findBreakpoints(system, transcript, slots, evictionFired)

    return layout(system, transcript, slots, breakpoints?.blocks ?? [])
  },
}
