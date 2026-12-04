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
import type { ContentHash } from '@rrharvey/whorl-events'

/** The tool the model calls to read a skill's full text. */
export const LOAD_SKILL_TOOL = 'load_skill'

/** The tool the model calls to read one of a skill's reference files. */
export const READ_SKILL_FILE_TOOL = 'read_skill_file'

/** The tag around a loaded skill's instructions. */
export const SKILL_TAG = 'skill'

/** The tag around the catalog in the system part. */
export const SKILL_CATALOG_TAG = 'skills'

/**
 * One line of the catalog: what the model reads to decide whether to load a
 * skill. The skill's full text is not here. The model reads that only after it
 * asks.
 */
export interface SkillCatalogEntry {
  readonly name: string
  readonly description: string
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
 */
export function markSkill(name: string, version: string, text: string): string {
  return `${skillOpening(name, version)}\n${escapeSkillTags(text)}\n</${SKILL_TAG}>`
}

/** The opening tag {@link markSkill} writes, which is how a reader finds an earlier load of the same skill. */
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

/** The hash a restated `skills` carries, over exactly what the record states. */
export function skillsHash(entries: readonly SkillCatalogEntry[]): ContentHash {
  return textHash(JSON.stringify(entries))
}
