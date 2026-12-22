/**
 * Adds a step's provider options to the request a renderer built.
 *
 * Every renderer needs the same three rules: read only this provider's
 * options, never let one replace something Whorl controls, and write the same
 * bytes live as in a later rebuild. They live here so each renderer only has
 * to list the fields Whorl controls.
 */

import { AssemblyError } from './policy.js'
import type { ModelSettings } from './render.js'

/**
 * The request fields a provider option may not name, each with what to do
 * about it. A key is a field name, or a path into nested objects joined by
 * dots, such as `output_config.effort`. A field listed here covers everything
 * inside it.
 *
 * @advanced
 */
export type ReservedFields = Readonly<Record<string, string>>

/**
 * Merges the options the settings hold for one provider into a request body.
 *
 * An object merges field by field, so an option can sit beside a field Whorl
 * wrote in the same object. Any other value, a list included, goes in whole.
 *
 * Throws an `AssemblyError` with the code `provider-option-reserved` when an
 * option names a reserved field, whether or not this request holds it. The
 * step then fails before any call goes out.
 *
 * Call it last, once the body holds everything else. The body is changed in
 * place. `without` names options to leave out of this one request.
 *
 * @advanced
 */
export function addProviderOptions(
  body: Record<string, unknown>,
  providerId: string,
  settings: ModelSettings,
  reserved: ReservedFields,
  without: readonly string[] = [],
): void {
  const given = settings.providerOptions?.[providerId]
  if (given === undefined) return
  // The log keeps the options as JSON, and a rebuild renders what the log
  // kept. Reading them through JSON here gives the live request the same
  // values, so an `undefined` or a date cannot make the two differ.
  const options: unknown = JSON.parse(JSON.stringify(given))
  if (!isRecord(options)) {
    throw new AssemblyError(
      'provider-option-invalid',
      `providerOptions.${providerId} must be an object`,
    )
  }
  for (const name of without) delete options[name]
  merge(body, options, '', { providerId, reserved })
}

interface MergeContext {
  readonly providerId: string
  readonly reserved: ReservedFields
}

function merge(
  target: Record<string, unknown>,
  options: Record<string, unknown>,
  prefix: string,
  context: MergeContext,
): void {
  for (const [key, value] of Object.entries(options)) {
    const path = `${prefix}${key}`
    const instead = Object.hasOwn(context.reserved, path) ? context.reserved[path] : undefined
    if (instead !== undefined) throw reservedError(path, instead, context)
    if (isRecord(value)) {
      const held = target[key]
      const next: Record<string, unknown> = isRecord(held) ? { ...held } : {}
      merge(next, value, `${path}.`, context)
      target[key] = next
      continue
    }
    // Replacing the whole object would drop the reserved field inside it.
    const inside = Object.entries(context.reserved).find(([name]) => name.startsWith(`${path}.`))
    if (inside !== undefined) throw reservedError(inside[0], inside[1], context)
    target[key] = value
  }
}

function reservedError(path: string, instead: string, { providerId }: MergeContext): AssemblyError {
  return new AssemblyError(
    'provider-option-reserved',
    `providerOptions.${providerId} sets ${path}, which Whorl controls: ${instead}`,
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
