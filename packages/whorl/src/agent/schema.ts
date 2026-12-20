/**
 * The shape a schema library gives a schema when it implements Standard
 * Schema and its JSON Schema extension, as Zod, Valibot and ArkType do. The
 * types are written out here so that no schema library, and no package of
 * the standard's own, becomes a dependency of Whorl.
 */

import type { ToolArguments } from '../tools/index.js'

/**
 * One problem a schema found in a value: what is wrong, and where.
 *
 * @stable
 */
export interface SchemaIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

/**
 * A schema's answer for one value: the parsed value, or the issues it found.
 *
 * @stable
 */
export type SchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly SchemaIssue[] }

/**
 * A schema that can both check a value and describe itself as JSON Schema.
 * `tool()` takes one as `inputSchema`, sends the model the JSON Schema it
 * describes, and checks each call's arguments with `validate` before `run`.
 *
 * @stable
 */
export interface StandardToolSchema<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    validate(value: unknown): SchemaResult<Output> | Promise<SchemaResult<Output>>
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
    readonly jsonSchema: {
      input(options: {
        readonly target: string
        readonly libraryOptions?: Record<string, unknown>
      }): Record<string, unknown>
    }
  }
}

/**
 * What a tool's `inputSchema` may be: plain JSON Schema, or a schema that describes itself.
 *
 * @stable
 */
export type ToolInputSchema = Readonly<Record<string, unknown>> | StandardToolSchema

/**
 * The arguments `run` receives for a schema: the schema's output type, or plain JSON.
 *
 * @stable
 */
export type ArgumentsOf<Schema extends ToolInputSchema> =
  Schema extends StandardToolSchema<unknown, infer Output> ? Output : ToolArguments

/** Whether an input schema is a Standard Schema rather than plain JSON Schema. */
export function isStandardSchema(schema: ToolInputSchema): schema is StandardToolSchema {
  return '~standard' in schema
}

/**
 * The JSON Schema a Standard Schema describes, in draft 2020-12, with its
 * `$schema` key dropped, because a model reads the shape and not the draft.
 */
export function jsonSchemaOf(name: string, schema: StandardToolSchema): Record<string, unknown> {
  const props = schema['~standard']
  // A library that implements only the validating half has no converter.
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- see above
  if (props.jsonSchema === undefined) {
    throw new TypeError(
      `${name}: the ${props.vendor} schema cannot describe itself as JSON Schema. ` +
        'Pass plain JSON Schema as inputSchema, or a schema library that implements Standard JSON Schema.',
    )
  }
  const { $schema: _, ...described } = props.jsonSchema.input({ target: 'draft-2020-12' })
  return described
}

/** The issues as one line the model can read and correct its call from. */
export function describeIssues(issues: readonly SchemaIssue[]): string {
  return issues
    .map((issue) => {
      const path = (issue.path ?? [])
        .map((segment) => String(typeof segment === 'object' ? segment.key : segment))
        .join('.')
      return path === '' ? issue.message : `${path}: ${issue.message}`
    })
    .join('; ')
}
