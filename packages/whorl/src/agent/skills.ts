/**
 * Skills: named sets of instructions a model loads only when a task needs them.
 *
 * A host lists its skills on `defineAgent`. From that list Whorl builds three
 * things:
 *
 * - The catalog, one line per skill, which the default policy writes into the
 *   system part of every request.
 * - The `load_skill` tool. It returns a skill's full text inside a `<skill>`
 *   tag, and keeps its newest results when old turns are trimmed.
 * - The `read_skill_file` tool, offered only when some skill has reference
 *   files. A file comes back as an ordinary tool result and is trimmed like
 *   one, because reference files are long and usually read once.
 *
 * A person may also call a skill whose `calledBy` allows it. Its text then goes
 * into the conversation with their message, and no tool is involved.
 *
 * This follows the open Agent Skills format. The model always sees the short
 * catalog, and it pays for a skill's full text only after it asks for it.
 */

import type { CalledSkill } from '../conversation/index.js'
import type { CallableSkill, CallableSkills, SkillCatalogEntry } from '../run/index.js'
import { contentLabel, inlineText } from '../run/content.js'
import {
  keptSkillLoads,
  LOAD_SKILL_TOOL,
  markSkill,
  READ_SKILL_FILE_TOOL,
  skillOpening,
  UnknownSkillError,
  type SkillPathMessage,
} from '../run/skills.js'
import type { ToolHandler } from '../tools/index.js'
import { tool } from './tool.js'

/**
 * How many loaded skills stay in view when old turns are trimmed, unless the host sets `skillLimit`.
 *
 * @stable
 */
export const DEFAULT_SKILL_LIMIT = 4

/** The longest description the Agent Skills format allows. */
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_ARGUMENT_HINT_LENGTH = 200

/**
 * A name the Agent Skills format allows: lowercase letters, digits and single
 * hyphens, at most 64 characters, starting and ending with a letter or digit.
 */
const SKILL_NAME = /^[a-z0-9](?:-?[a-z0-9])*$/u
const MAX_NAME_LENGTH = 64

/** Widened to strings, because a plain JavaScript config can hold any. */
const CALLERS: ReadonlySet<string> = new Set(['model', 'person', 'both'])

/**
 * One reference file a skill offers, read only when the model asks for it.
 *
 * @stable
 */
export interface SkillFile {
  /** How the skill names the file, such as `wind-thresholds.md`. Unique within the skill. */
  readonly path: string
  /** One line on what the file holds, shown to the model when the skill loads. */
  readonly description: string
  /** Returns the file's text. Called each time the model reads the file. */
  readonly load: () => string | Promise<string>
}

/**
 * One skill, as a host declares it on `defineAgent`.
 *
 * @stable
 */
export interface Skill {
  /**
   * How the model asks for the skill. Lowercase letters, digits and hyphens,
   * at most 64 characters, as the Agent Skills format requires.
   */
  readonly name: string
  /** One line in the catalog. The model reads it to decide when to load the skill. */
  readonly description: string
  /**
   * Who may call the skill. `model` is the default: the model loads it when a
   * task fits. `person` keeps it from the model, so it loads only when a
   * message calls it, which suits a task someone should choose to start.
   * `both` allows either.
   *
   * Clients can list the name and description of a `person` or `both` skill,
   * so write those for users to read.
   */
  readonly calledBy?: 'model' | 'person' | 'both'
  /**
   * What a person types after the skill's name, such as `[issue number]`.
   * Clients show it beside the name. It is a hint only: whatever text comes
   * with the call reaches the model as the skill's arguments.
   */
  readonly argumentHint?: string
  /**
   * It goes on the `<skill>` tag, so the record shows which text the model
   * read, and a skill loaded at an older version loads again. Leave it out and
   * Whorl uses the start of a hash of the instructions and the file list, such
   * as `sha256:9f2c41d07ab3`, so an edited skill loads again by itself. The
   * hash does not cover what is inside the reference files. A version you write
   * yourself needs a bump whenever the instructions change.
   */
  readonly version?: string
  /** Returns the skill's full text. Called each time the model loads the skill. */
  readonly instructions: () => string | Promise<string>
  /** Reference files the instructions may point the model to. */
  readonly files?: readonly SkillFile[]
  /**
   * The names of agent tools that stay off until this skill is loaded. Each
   * must be a tool in the agent's `tools`.
   *
   * Fewer tools on offer means fewer wrong picks. The price is the cache:
   * providers put the tool list at the front of the request, so the step
   * after a load that turns tools on pays full price for the whole request
   * once. A tool two skills name is offered when either one is loaded.
   */
  readonly tools?: readonly string[]
}

/**
 * Checks a list of skills, and throws a `TypeError` naming each problem.
 *
 * Here because a definition often comes from a plain JavaScript config file
 * that no compiler checked. A misspelled field there would otherwise make a
 * skill the model can see and never load.
 */
export function checkSkills(skills: readonly Skill[], skillLimit: number): void {
  const issues: string[] = []
  if (!Number.isInteger(skillLimit) || skillLimit < 1) {
    issues.push(`skillLimit must be a whole number of at least 1, got ${skillLimit}`)
  }
  const names = new Set<string>()
  for (const [index, skill] of skills.entries()) {
    const label = typeof skill.name === 'string' ? `skill "${skill.name}"` : `skills[${index}]`
    if (typeof skill.name !== 'string' || !isSkillName(skill.name)) {
      issues.push(
        `${label}: the name must be 1 to 64 lowercase letters, digits and single hyphens, starting and ending with a letter or digit`,
      )
    } else if (names.has(skill.name)) {
      issues.push(`two skills are declared with the same name: ${skill.name}`)
    } else {
      names.add(skill.name)
    }
    if (
      typeof skill.description !== 'string' ||
      skill.description.trim() === '' ||
      skill.description.length > MAX_DESCRIPTION_LENGTH
    ) {
      issues.push(`${label}: the description must be 1 to 1024 characters`)
    }
    if (
      skill.version !== undefined &&
      (typeof skill.version !== 'string' || skill.version.trim() === '')
    ) {
      issues.push(`${label}: the version, when given, must be a non-empty string`)
    }
    if (
      skill.argumentHint !== undefined &&
      (typeof skill.argumentHint !== 'string' ||
        skill.argumentHint.trim() === '' ||
        skill.argumentHint.length > MAX_ARGUMENT_HINT_LENGTH)
    ) {
      issues.push(`${label}: the argumentHint, when given, must be 1 to 200 characters`)
    }
    if (skill.calledBy !== undefined && !CALLERS.has(skill.calledBy)) {
      issues.push(`${label}: calledBy must be "model", "person" or "both"`)
    }
    if (typeof skill.instructions !== 'function') {
      issues.push(`${label}: instructions must be a function that returns the skill's text`)
    }
    const paths = new Set<string>()
    for (const [fileIndex, file] of (skill.files ?? []).entries()) {
      const fileLabel = `${label} files[${fileIndex}]`
      if (typeof file.path !== 'string' || file.path.trim() === '') {
        issues.push(`${fileLabel}: the path must be a non-empty string`)
      } else if (paths.has(file.path)) {
        issues.push(`${label} lists the file ${file.path} twice`)
      } else {
        paths.add(file.path)
      }
      if (typeof file.description !== 'string' || file.description.trim() === '') {
        issues.push(`${fileLabel}: the description must be a non-empty string`)
      }
      if (typeof file.load !== 'function') {
        issues.push(`${fileLabel}: load must be a function that returns the file's text`)
      }
    }
    if (skill.tools !== undefined) {
      if (!Array.isArray(skill.tools)) {
        issues.push(`${label}: tools must be a list of tool names`)
      } else {
        const named = new Set<string>()
        for (const entry of skill.tools as readonly unknown[]) {
          if (typeof entry !== 'string' || entry.trim() === '') {
            issues.push(`${label}: each entry in tools must be a tool name`)
          } else if (named.has(entry)) {
            issues.push(`${label} lists the tool ${entry} twice`)
          } else {
            named.add(entry)
          }
        }
      }
    }
  }
  if (issues.length > 0) throw new TypeError(`invalid skills:\n- ${issues.join('\n- ')}`)
}

function isSkillName(name: string): boolean {
  return name.length <= MAX_NAME_LENGTH && SKILL_NAME.test(name)
}

/** The catalog entries the default policy writes into the system part. */
export function skillCatalogEntries(skills: readonly Skill[]): readonly SkillCatalogEntry[] {
  return skills.map(({ name, description, tools, calledBy }) => ({
    name,
    description,
    ...(tools === undefined || tools.length === 0 ? {} : { tools }),
    ...(calledBy === 'person' ? { calledBy } : {}),
  }))
}

/** The names of the tools Whorl builds for skills. A host tool may not use them. */
export const SKILL_TOOL_NAMES: readonly string[] = [LOAD_SKILL_TOOL, READ_SKILL_FILE_TOOL]

/**
 * The skills a person may call, or `undefined` when there are none.
 */
export function callableSkills(
  skills: readonly Skill[],
  skillLimit: number,
): CallableSkills | undefined {
  const callable = skills.filter(
    (skill) => skill.calledBy === 'person' || skill.calledBy === 'both',
  )
  if (callable.length === 0) return undefined
  const byName = new Map(callable.map((skill) => [skill.name, skill]))
  return {
    list: callable.map(asListed),
    call: async (name, path): Promise<CalledSkill> => {
      const skill = byName.get(name)
      if (skill === undefined) throw new UnknownSkillError(name)
      const { version, read } = await openSkill(skill)
      if (isLoaded(path, name, version, skillLimit)) return { name, version }
      const content = inlineText(markSkill(name, version, await read()), ['internal'])
      return { name, version, content }
    },
  }
}

/** A skill as a client is shown it. */
function asListed({ name, description, argumentHint }: Skill): CallableSkill {
  return argumentHint === undefined ? { name, description } : { name, description, argumentHint }
}

/**
 * The tools Whorl builds for a list of skills: `load_skill` when the model may
 * load some skill, and `read_skill_file` when some skill has reference files.
 * None at all for an agent with no skills.
 *
 * @stable
 */
export function skillTools(skills: readonly Skill[], skillLimit: number): readonly ToolHandler[] {
  const loadable = skills.filter((skill) => skill.calledBy !== 'person')
  const tools = loadable.length === 0 ? [] : [loadSkillTool(loadable, skillLimit)]
  if (skills.some((skill) => (skill.files ?? []).length > 0)) tools.push(readSkillFileTool(skills))
  return tools
}

function loadSkillTool(skills: readonly Skill[], skillLimit: number): ToolHandler {
  const byName = new Map(skills.map((skill) => [skill.name, skill]))
  const names = skills.map((skill) => skill.name).join(', ')
  return tool({
    name: LOAD_SKILL_TOOL,
    description:
      'Loads the full instructions of a skill listed in the system prompt. Call it before you start a task the skill covers, and follow the instructions it returns.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The name of the skill, as the list gives it.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    // The loaded skill stays in view when old turns are trimmed. The newest
    // `skillLimit` loads are kept, so skills cannot crowd out the conversation.
    keepNewestResults: skillLimit,
    run: async (args, context) => {
      const name = args['name']
      const skill = typeof name === 'string' ? byName.get(name) : undefined
      if (skill === undefined) {
        return {
          content: `There is no skill named ${JSON.stringify(name)}. The skills are: ${names}.`,
          isError: true,
        }
      }
      const { version, read } = await openSkill(skill)
      // An error result, so it takes no kept place and cannot push the skill
      // it points at out of the newest loads.
      if (isLoaded(context.path, skill.name, version, skillLimit)) {
        return {
          content: `The skill ${skill.name} is already loaded. Its instructions are earlier in this conversation.`,
          isError: true,
        }
      }
      return markSkill(skill.name, version, await read())
    },
  })
}

/**
 * A skill's version, and a function that reads its full text.
 *
 * A skill with no version is labeled from its text, so that text has to be
 * read before anything can say whether this version is loaded. It is read once.
 */
async function openSkill(
  skill: Skill,
): Promise<{ readonly version: string; readonly read: () => Promise<string> }> {
  const read = async (): Promise<string> => withFileList(skill, await skill.instructions())
  if (skill.version !== undefined) return { version: skill.version, read }
  const text = await read()
  return { version: contentLabel(text), read: () => Promise.resolve(text) }
}

/** The instructions, followed by the reference files the skill offers, when it has any. */
function withFileList(skill: Skill, instructions: string): string {
  const files = skill.files ?? []
  if (files.length === 0) return instructions
  return [
    instructions,
    '',
    `Reference files for this skill. Read one with the ${READ_SKILL_FILE_TOOL} tool when you need it:`,
    ...files.map((file) => `- ${file.path}: ${file.description.replaceAll(/\s+/gu, ' ').trim()}`),
  ].join('\n')
}

/**
 * Whether this version of the skill is among the kept loads on the path: the
 * newest `skillLimit` of the model's loads and the skills a person called.
 *
 * The same count the default policy keeps from trimming, so a skill this
 * reports as loaded is one the model can still see. A load that has fallen out
 * of the newest ones may be trimmed, so the skill loads again.
 */
function isLoaded(
  path: readonly SkillPathMessage[],
  name: string,
  version: string,
  skillLimit: number,
): boolean {
  const opening = skillOpening(name, version)
  return keptSkillLoads(path, skillLimit).some((text) => text.startsWith(opening))
}

function readSkillFileTool(skills: readonly Skill[]): ToolHandler {
  const withFiles = skills.filter((skill) => (skill.files ?? []).length > 0)
  const byName = new Map(withFiles.map((skill) => [skill.name, skill]))
  return tool({
    name: READ_SKILL_FILE_TOOL,
    description:
      "Reads one of a skill's reference files. A loaded skill lists its files and what each one holds.",
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'The name of the skill the file belongs to.' },
        path: { type: 'string', description: 'The path of the file, as the skill lists it.' },
      },
      required: ['skill', 'path'],
      additionalProperties: false,
    },
    run: async (args, context) => {
      const name = args['skill']
      const skill = typeof name === 'string' ? byName.get(name) : undefined
      // A skill only a person can call stays unknown to the model until one
      // has called it in this conversation.
      const known = (entry: Skill): boolean =>
        entry.calledBy !== 'person' ||
        context.path.some((message) => message.skill?.name === entry.name)
      if (skill === undefined || !known(skill)) {
        const names = withFiles.filter(known).map((entry) => entry.name)
        const listed = names.length === 0 ? '' : ` The skills with files are: ${names.join(', ')}.`
        return {
          content: `No skill named ${JSON.stringify(name)} has reference files.${listed}`,
          isError: true,
        }
      }
      const files = skill.files ?? []
      const file = files.find((entry) => entry.path === args['path'])
      if (file === undefined) {
        const paths = files.map((entry) => entry.path).join(', ')
        return {
          content: `The skill ${skill.name} has no file ${JSON.stringify(args['path'])}. Its files are: ${paths}.`,
          isError: true,
        }
      }
      return file.load()
    },
  })
}
