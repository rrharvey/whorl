/**
 * Reads a restated field of a step's `context.assembled` record.
 *
 * A step states a field in full, in the event or in a blob, or points back at
 * an earlier step of the same run that did. This follows the pointer and reads
 * the blob, so a caller gets the value whichever way the step wrote it.
 */

import type { ConversationScope, StorageDriver } from '@rrharvey/whorl/log'
import {
  isStated,
  readStatement,
  type ContextAssembledPayload,
  type Restated,
} from '@rrharvey/whorl/run'

/**
 * The value, `undefined` when the step recorded no such field, or
 * `'unavailable'` when the pointer leads to nothing this stream holds.
 */
export async function resolveRestated<T>(
  driver: StorageDriver,
  scope: ConversationScope,
  events: readonly { readonly seq: number; readonly payload: unknown }[],
  field: Restated<T> | undefined,
  read: (recipe: ContextAssembledPayload) => Restated<T> | undefined,
): Promise<T | undefined | 'unavailable'> {
  if (field === undefined) return undefined
  if (isStated(field)) return (await readStatement(driver, scope, field)) ?? 'unavailable'

  const carrier = events.find((event) => event.seq === field.seq)
  const stated =
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    carrier === undefined ? undefined : read(carrier.payload as ContextAssembledPayload)
  if (stated === undefined || !isStated(stated) || stated.hash !== field.hash) return 'unavailable'
  return (await readStatement(driver, scope, stated)) ?? 'unavailable'
}
