/**
 * Notices a hook, resolver, guardrail or hand-labeled prompt that changed while
 * its version stayed the same.
 *
 * Whorl records each version beside what the piece did, so a developer can
 * tell runs of the old code from runs of the new. A forgotten bump gives both
 * the same label, and nothing on the log shows it. `whorl-dev` calls this at
 * start. It compares a hash of each piece with the hash it last saw under that
 * version, kept in a small file beside the database.
 *
 * For code it hashes the text of the function itself. An edit to a helper the
 * function calls goes unnoticed, and reformatting the function is reported, so
 * this is a reminder and never a check that stops anything.
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AgentRunConfig } from '@rharvey/whorl/run'

const SUFFIX = '.versions.json'
const IN_MEMORY = ':memory:'

interface VersionedPiece {
  /** How a message names it, such as `guardrail "tone"`. */
  readonly name: string
  readonly version: string
  readonly content: string
}

/** Where the file for a database goes: `<database>.versions.json`, as an absolute path. */
export function versionsPath(dbPath: string): string {
  return `${resolve(dbPath)}${SUFFIX}`
}

/**
 * One message for each piece whose content changed under an unchanged version,
 * then remembers what it saw. So each change is reported once.
 *
 * An in-memory database has nothing to compare against and gets no file. A file
 * that cannot be read counts as empty. One that cannot be written is reported,
 * and `whorl-dev` carries on.
 */
export function checkVersions(
  dbPath: string,
  ...agents: readonly AgentRunConfig[]
): readonly string[] {
  if (dbPath === IN_MEMORY) return []
  const path = versionsPath(dbPath)
  const known = readKnown(path)
  const messages: string[] = []
  let changed = false
  const pieces = agents.flatMap((config) => piecesOf(config).map((piece) => ({ config, piece })))
  for (const { config, piece } of pieces) {
    // The agent's name is part of the key, because two agents may share a
    // database and each have a hook called `profile` at version 1.
    const key = JSON.stringify([config.agent ?? '', piece.name, piece.version])
    const hash = createHash('sha256').update(piece.content).digest('hex')
    const before = known.get(key)
    if (before === hash) continue
    known.set(key, hash)
    changed = true
    if (before !== undefined) {
      messages.push(
        `${agents.length > 1 ? `${config.agent}: ` : ''}${piece.name} changed but its version is still ${JSON.stringify(piece.version)}. ` +
          'Bump the version if it behaves differently, so new runs can be told from old ones.',
      )
    }
  }
  if (changed) {
    try {
      writeFileSync(path, `${JSON.stringify(Object.fromEntries(known), undefined, 2)}\n`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      messages.push(`could not save ${path}, so version changes may go unnoticed: ${reason}`)
    }
  }
  return messages
}

function readKnown(path: string): Map<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof value !== 'object' || value === null) return new Map()
    return new Map(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    )
  } catch {
    return new Map()
  }
}

// The methods are only turned into text here, never called, so losing `this` is harmless.
/* oxlint-disable typescript/unbound-method */
function piecesOf(config: AgentRunConfig): readonly VersionedPiece[] {
  const prompt = config.assembly.systemPrompt
  const resolverIds = new Set(
    (config.slots?.declarations ?? []).flatMap((slot) => slot.resolver ?? []),
  )
  const resolvers = [...resolverIds].flatMap((id) => config.slots?.resolvers?.get(id) ?? [])
  const guardrails = config.guardrails ?? (config.guardrail === undefined ? [] : [config.guardrail])
  return [
    // A label Whorl made from the text can never go stale. Skipping it keeps
    // the file from gaining a line for every edit of the prompt.
    ...(prompt?.version === undefined || prompt.version.startsWith('sha256:')
      ? []
      : [{ name: 'the system prompt', version: prompt.version, content: prompt.text }]),
    ...(config.hooks?.hooks ?? []).map((hook) => ({
      name: `hook "${hook.id}"`,
      version: hook.version,
      content: String(hook.run),
    })),
    ...resolvers.map((resolver) => ({
      name: `resolver "${resolver.id}"`,
      version: resolver.version,
      content: String(resolver.resolve),
    })),
    ...guardrails.map((guardrail) => ({
      name: `guardrail "${guardrail.id}"`,
      version: guardrail.version,
      content: `${String(guardrail.check)}\n${String(guardrail.covers)}`,
    })),
  ]
}
/* oxlint-enable typescript/unbound-method */
