/**
 * Joining a few strings into one key that two different sets of parts cannot
 * collide on.
 *
 * Picking a separator character is the obvious way and the wrong one: whatever
 * character is chosen can turn up inside an id, and then two different things
 * share a key. Saying how long each part is first closes that off, costs
 * nothing, and needs no upkeep. `streamKey` in the log package does the same
 * thing for the same reason.
 *
 * Do not go back to a separator, and especially not to a zero byte: that is
 * what used to be here, and it made git treat these files as binary and stop
 * showing their diffs.
 */
export function compositeKey(...parts: readonly string[]): string {
  return parts.map((part) => `${part.length}:${part}`).join('/')
}
