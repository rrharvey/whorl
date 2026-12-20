/**
 * The text the default policy writes for skills: the catalog in the system
 * part, and the `<skill>` tag around a loaded skill's instructions.
 *
 * A skill is a named set of instructions a model loads only when a task needs
 * it. The model always sees one catalog line per skill, and it reads a skill's
 * full text only after it calls the `load_skill` tool. The tool's result goes
 * into the conversation like any other tool result, so it is on the record and
 * joins the cached front of the request on the next step.
 *
 * Every string here is part of the payload, so changing any of them is an
 * `assemblyPolicyVersion` bump.
 */

import { textHash } from './content.js'
import type { ContentHash, ContentPart } from '../events/index.js'

/**
 * The tool the model calls to read a skill's full text.
 *
 * @advanced
 */
export const LOAD_SKILL_TOOL = 'load_skill'

/**
 * The tool the model calls to read one of a skill's reference files.
 *
 * @internal
 */
export const READ_SKILL_FILE_TOOL = 'read_skill_file'

/**
 * The tag around a loaded skill's instructions.
 *
 * @internal
 */
export const SKILL_TAG = 'skill'

/**
 * The tag around the catalog in the system part.
 *
 * @internal
 */
export const SKILL_CATALOG_TAG = 'skills'

/**
 * One line of the catalog: what the model reads to decide whether to load a
 * skill. The skill's full text is not here. The model reads that only after it
 * asks.
 *
 * @stable
 */
export interface SkillCatalogEntry {
  readonly name: string
  readonly description: string
  /**
   * The names of the agent's tools that stay off until this skill is loaded.
   * Absent when the skill holds back no tool. The catalog line does not show
   * them, so the model learns of a tool only once it may call it.
   */
  readonly tools?: readonly string[]
}

/**
 * A `<` that starts either skill tag, opening or closing, in any letter case
 * and with any spaces around the slash. The lookahead stops a longer name, such
 * as `<skillset>`, from matching.
 */
const SKILL_TAG_START = new RegExp(
  `<(?=\\s*/?\\s*(?:${SKILL_CATALOG_TAG}|${SKILL_TAG})(?![\\w.:-]))`,
  'giu',
)

/**
 * Rewrites the `<` that would start either skill tag as `&lt;`, and leaves
 * every other character as it was.
 *
 * The policy runs this over every tool result except a real `load_skill`
 * result, and over every slot member. Without it, a web page a tool fetched
 * could hold `<skill name="x">` and pose as instructions from the host.
 *
 * @internal
 */
export function escapeSkillTags(text: string): string {
  return text.replace(SKILL_TAG_START, '&lt;')
}

/**
 * A skill's instructions, wrapped in the tag the notice explains.
 *
 * `<skill name="…" version="…">`, the text on its own lines between the tags.
 * The name and version go through `JSON.stringify`, so a `"` in them cannot end
 * the attribute. The text goes through {@link escapeSkillTags}, so a skill that
 * quotes `</skill>` cannot end its own tag early.
 *
 * The built `load_skill` tool calls this, so the tool node holds exactly the
 * text the model reads.
 *
 * @internal
 */
export function markSkill(name: string, version: string, text: string): string {
  return `${skillOpening(name, version)}\n${escapeSkillTags(text)}\n</${SKILL_TAG}>`
}

/**
 * The opening tag {@link markSkill} writes, which is how a reader finds an earlier load of the same skill.
 *
 * @internal
 */
export function skillOpening(name: string, version: string): string {
  const attribute = (value: string): string => escapeSkillTags(JSON.stringify(value))
  return `<${SKILL_TAG} name=${attribute(name)} version=${attribute(version)}>`
}

/**
 * The catalog the policy adds to the system part, or `undefined` when the agent
 * declares no skills.
 *
 * It depends only on the skills the agent declared. Loading a skill never
 * changes it, so the system part reads the same on every step and stays
 * cached. Each description is folded onto one line, because the catalog is a
 * list with one skill per line.
 *
 * @internal
 */
export function skillCatalog(entries: readonly SkillCatalogEntry[]): string | undefined {
  if (entries.length === 0) return undefined
  const lines = entries.map(
    (entry) =>
      `- ${entry.name}: ${escapeSkillTags(entry.description.replaceAll(/\s+/gu, ' ').trim())}`,
  )
  return [
    `<${SKILL_CATALOG_TAG}>`,
    `You can load a skill with the ${LOAD_SKILL_TOOL} tool. Load one before you start a task its description covers.`,
    ...lines,
    `</${SKILL_CATALOG_TAG}>`,
  ].join('\n')
}

/**
 * The hash a restated `skills` carries, over exactly what the record states.
 *
 * @internal
 */
export function skillsHash(entries: readonly SkillCatalogEntry[]): ContentHash {
  return textHash(JSON.stringify(entries))
}

/**
 * A message on the conversation path, with only what finding skill loads reads.
 *
 * @advanced
 */
export interface SkillPathMessage {
  readonly role: string
  readonly parts: readonly ContentPart[]
  readonly toolCalls?: readonly { readonly toolCallId: string; readonly name: string }[]
  readonly toolCallId?: string
  readonly isError?: boolean
}

/**
 * The text of each kept `load_skill` result on the path, newest first.
 *
 * Kept means among the newest `limit` results that are not errors. That is
 * the count the default policy keeps from trimming, so a skill whose load is
 * here is one the model can still read. An older load may have been trimmed.
 *
 * @internal
 */
export function keptSkillLoads(
  path: readonly SkillPathMessage[],
  limit: number,
): readonly string[] {
  const loads = new Set<string>()
  for (const message of path) {
    for (const call of message.toolCalls ?? []) {
      if (call.name === LOAD_SKILL_TOOL) loads.add(call.toolCallId)
    }
  }
  const kept: string[] = []
  for (const message of path.toReversed()) {
    if (kept.length >= limit) break
    if (message.role !== 'tool' || message.toolCallId === undefined) continue
    if (!loads.has(message.toolCallId) || message.isError === true) continue
    kept.push(leadingText(message.parts))
  }
  return kept
}

/** The text a message's first part starts with: inline data, or the preview of a large part. */
function leadingText(parts: readonly ContentPart[]): string {
  const part = parts[0]
  if (part === undefined) return ''
  if (part.kind === 'inline') return part.data
  if (part.kind === 'ref') return part.preview ?? ''
  return ''
}

/**
 * The tools that skills hold back on this step, each with the names of the
 * skills that would offer it.
 *
 * A tool is held back when at least one skill names it and none of the
 * skills that name it has a kept load on the path. Two skills may name the
 * same tool, and a kept load of either one offers it. `limit` is how many
 * loads are kept, which is the `keepNewestResults` of the `load_skill` tool.
 *
 * @advanced
 */
export function skillHeldTools(
  skills: readonly SkillCatalogEntry[],
  path: readonly SkillPathMessage[],
  limit: number,
): ReadonlyMap<string, readonly string[]> {
  if (!skills.some((skill) => (skill.tools ?? []).length > 0)) return new Map()
  const loads = keptSkillLoads(path, limit)
  const loaded = (name: string): boolean => {
    const prefix = `<${SKILL_TAG} name=${escapeSkillTags(JSON.stringify(name))} `
    return loads.some((text) => text.startsWith(prefix))
  }
  const owners = new Map<string, string[]>()
  const offered = new Set<string>()
  for (const skill of skills) {
    const open = loaded(skill.name)
    for (const tool of skill.tools ?? []) {
      if (open) offered.add(tool)
      const list = owners.get(tool) ?? []
      list.push(skill.name)
      owners.set(tool, list)
    }
  }
  const held = new Map<string, readonly string[]>()
  for (const [tool, names] of owners) {
    if (!offered.has(tool)) held.set(tool, names)
  }
  return held
}

/**
 * Throws a `TypeError` when a skill holds back a tool the run does not
 * declare, or one of the two tools Whorl builds for skills.
 *
 * Checked before a run starts, because a misspelled name would otherwise
 * leave a tool the model can never be offered, and nothing would say why.
 *
 * @internal
 */
export function checkSkillTools(
  skills: readonly SkillCatalogEntry[],
  declared: readonly string[],
): void {
  const issues: string[] = []
  const names = new Set(declared)
  for (const skill of skills) {
    for (const tool of skill.tools ?? []) {
      if (tool === LOAD_SKILL_TOOL || tool === READ_SKILL_FILE_TOOL) {
        issues.push(`skill "${skill.name}" holds back ${tool}, which skills need from the start`)
      } else if (!names.has(tool)) {
        issues.push(
          `skill "${skill.name}" names the tool ${tool}, and the agent declares no tool by that name`,
        )
      }
    }
  }
  if (issues.length > 0) throw new TypeError(`invalid skill tools:\n- ${issues.join('\n- ')}`)
}
