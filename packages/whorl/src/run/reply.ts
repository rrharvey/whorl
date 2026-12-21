/**
 * A reply schema: the shape a step's final text must take, as JSON.
 *
 * The host sets one on the agent, the turn or a step. Each renderer sends the
 * JSON Schema with its provider's own field, and the provider holds the model
 * to it while it writes. A reply can still miss the shape: the model may
 * refuse, or stop at the output token limit. So the loop checks the final text
 * before the host or a client sees it. It parses the text as JSON and, when
 * the host gave a Standard Schema, runs the schema's `validate` on the value.
 * Plain JSON Schema is parsed and not validated, because the provider already
 * enforced it and a validator would be a dependency.
 *
 * A reply that misses fails the turn, unless the host allowed retries. A retry
 * runs the next step from the same messages with a note that says what was
 * wrong, sent the way a guardrail's note is.
 */

import {
  describeIssues,
  isStandardSchema,
  jsonSchemaOf,
  type SchemaResult,
  type StandardToolSchema,
} from '../agent/schema.js'
import type { ContentPart } from '../events/index.js'
import { strictSchemaIssues } from '../tools/strict.js'
import { markData } from './data-marking.js'
import type { ModelResponse } from './model.js'

/**
 * The shape a step's reply must take: plain JSON Schema, or a schema that
 * implements Standard Schema and its JSON Schema extension, such as one from
 * Zod, Valibot or ArkType.
 *
 * Every object in it must set `additionalProperties: false`, because every
 * provider's structured output refuses an open object. Whorl checks that when
 * the turn starts.
 *
 * @stable
 */
export type ReplySchema<Output = unknown> =
  | Readonly<Record<string, unknown>>
  | StandardToolSchema<unknown, Output>

/**
 * The value a reply schema parses a reply into: the Standard Schema's output
 * type, or `unknown` for plain JSON Schema.
 *
 * @stable
 */
export type ReplyOf<Schema> =
  Schema extends StandardToolSchema<unknown, infer Output> ? Output : unknown

/**
 * The failure code for a step whose model refused to write the reply.
 *
 * @internal
 */
export const REPLY_REFUSED = 'reply-refused'

/**
 * The failure code for a reply that is not JSON or does not match the schema.
 *
 * @internal
 */
export const REPLY_INVALID = 'reply-invalid'

/**
 * The id a reply retry's note carries among the guardrail notes. A guardrail
 * may not use it, so the two never take each other's place.
 *
 * @internal
 */
export const REPLY_NOTE_ID = 'reply-schema'

/**
 * A reply schema ready to send and to check with.
 *
 * @internal
 */
export interface ResolvedReplySchema {
  /** What the request sends and the record states. */
  readonly jsonSchema: Readonly<Record<string, unknown>>
  /** Present for a Standard Schema, whose `validate` checks the parsed value. */
  readonly standard?: StandardToolSchema
}

const resolved = new WeakMap<object, ResolvedReplySchema>()

/**
 * The JSON Schema a reply schema describes, and the schema that validates
 * it. Throws a `TypeError` that names every open object, so a host learns at
 * the start of a turn and not from a refused request.
 *
 * @internal
 */
export function resolveReplySchema(schema: ReplySchema): ResolvedReplySchema {
  const known = resolved.get(schema)
  if (known !== undefined) return known
  const result: ResolvedReplySchema = isStandardSchema(schema)
    ? { jsonSchema: jsonSchemaOf('replySchema', schema), standard: schema }
    : { jsonSchema: schema }
  const issues = strictSchemaIssues(result.jsonSchema, 'replySchema')
  if (issues.length > 0) {
    throw new TypeError(`the reply schema has open objects: ${issues.join('; ')}`)
  }
  resolved.set(schema, result)
  return result
}

/**
 * What checking a reply found: the parsed value, or what was wrong in words.
 *
 * @internal
 */
export type ReplyCheck =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: string }

/**
 * Every inline part's text, joined in order.
 *
 * @internal
 */
export function replyText(parts: readonly ContentPart[]): string {
  return parts.map((part) => (part.kind === 'inline' ? part.data : '')).join('')
}

/**
 * Parses a step's final text as JSON and validates it with a Standard
 * Schema when there is one. A reply cut off at the output token limit is a
 * miss whatever it holds, because the provider stopped holding it to the shape.
 *
 * @internal
 */
export async function checkReply(
  response: Pick<ModelResponse, 'parts' | 'stopReason'>,
  schema: ResolvedReplySchema,
): Promise<ReplyCheck> {
  if (response.stopReason === 'max-tokens') {
    return { ok: false, problem: 'the reply stopped at the output token limit before it was done' }
  }
  const text = replyText(response.parts)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      problem: `the reply is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (schema.standard === undefined) return { ok: true, value }
  const result: SchemaResult<unknown> = await schema.standard['~standard'].validate(value)
  if (result.issues !== undefined) {
    return {
      ok: false,
      problem: `the reply does not match the schema: ${describeIssues(result.issues)}`,
    }
  }
  return { ok: true, value: result.value }
}

/**
 * The note a reply retry sends the model, inside a `<context>` tag for the
 * reply schema. Every byte goes into the request, and the record states the
 * text it sent, so a rebuild never calls this.
 *
 * @internal
 */
export function replyNoteText(problem: string): string {
  return markData(
    REPLY_NOTE_ID,
    'This application held back a reply you wrote, and the user has not seen it. ' +
      'Write the reply again as JSON that matches the schema you were given. ' +
      'The problem was:\n' +
      problem,
    'host',
  )
}
