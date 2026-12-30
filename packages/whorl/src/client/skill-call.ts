/**
 * Reading a slash command out of what a person typed.
 *
 * A host never reads a message's text for a skill call, because it cannot tell
 * a command from a message that only starts with a slash. The client can: it
 * has the list of skills the person may call, and it showed them the menu.
 */

/**
 * A skill call read from typed text: the skill's name, and the rest of the
 * text as its arguments.
 *
 * @stable
 */
export interface SkillCall {
  readonly skill: string
  /** What followed the name, trimmed. Empty when nothing did. */
  readonly text: string
}

/**
 * Reads `/name arguments` as a call to one of `skills`. The text has to start
 * with the slash, and the name has to be in the list, so `/etc/hosts is empty`
 * stays an ordinary message. Returns `undefined` for one.
 *
 * @stable
 */
export function parseSkillCall(
  text: string,
  skills: readonly { readonly name: string }[],
): SkillCall | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  const name = match?.[1]
  if (name === undefined || !skills.some((skill) => skill.name === name)) return undefined
  return { skill: name, text: (match?.[2] ?? '').trim() }
}
