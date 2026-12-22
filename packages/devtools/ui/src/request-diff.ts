/**
 * What changed between two requests: the first byte that differs, and the
 * blocks that were added, removed or rewritten.
 *
 * A provider's cache reads a request from the front and stops at the first
 * byte that differs from the one before. So the first changed byte is the
 * answer to "why did this call read less from the cache than the last one".
 * The block list then says what the change was. Framework-free and
 * unit-tested.
 */

import type { RequestBlock, StepRequest } from '../../dist/advanced.js'

/** A request that was rebuilt, whether or not its hash matched. */
export type RebuiltRequest = Extract<StepRequest, { readonly body: string }>

export interface DiffLine {
  readonly kind: 'same' | 'removed' | 'added'
  readonly text: string
}

export interface BlockChange {
  /**
   * `same` blocks are in both requests with the same text. `added` blocks are
   * only in the later request and `removed` blocks only in the earlier one.
   * A `changed` block sits at the same place in both with different text.
   */
  readonly status: 'same' | 'added' | 'removed' | 'changed'
  readonly before?: RequestBlock
  readonly after?: RequestBlock
  /** On a changed block: its text line by line. */
  readonly lines?: readonly DiffLine[]
  /**
   * On a changed block too long to compare line by line: every line of the
   * earlier text shows as removed and every line of the later one as added.
   */
  readonly wholeText?: true
}

export interface RequestDiff {
  readonly identical: boolean
  /**
   * How many bytes the two request bodies share from the front. When the
   * bodies differ, this is the offset of the first byte that changed.
   */
  readonly sharedPrefixBytes: number
  readonly beforeBytes: number
  readonly afterBytes: number
  readonly blocks: readonly BlockChange[]
  /** Index into `blocks` of the first one that is not `same`. */
  readonly firstChangedBlock?: number
  /** Whether the two requests offered different tools. */
  readonly toolsChanged: boolean
  /** The recorded settings whose values differ, by field name. */
  readonly settingsChanged: readonly string[]
}

/** A block's whole text, the way the diff compares it. */
export function blockText(block: RequestBlock): string {
  return block.parts
    .map((part) => {
      if (part.kind === 'tool-call') return `${part.name ?? ''}(${part.text})`
      return part.text
    })
    .join('\n')
}

/** What makes two blocks the same block: where it sits, who speaks, and every byte of its text. */
function signature(block: RequestBlock): string {
  return JSON.stringify([
    block.region,
    block.role,
    block.parts.map((part) => [part.kind, part.toolCallId, part.name, part.text, part.isError]),
  ])
}

/**
 * The longest run of entries two lists share in order, as index pairs. This
 * is the textbook table, which is fine for the sizes here: a request holds
 * tens of blocks, and a block's text is capped before it reaches this.
 */
function commonPairs<T>(a: readonly T[], b: readonly T[]): (readonly [number, number])[] {
  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint32Array(rows * cols)
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] =
        a[i] === b[j]
          ? (table[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * cols + j] ?? 0, table[i * cols + j + 1] ?? 0)
    }
  }
  const pairs: (readonly [number, number])[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i, j])
      i += 1
      j += 1
    } else if ((table[(i + 1) * cols + j] ?? 0) >= (table[i * cols + j + 1] ?? 0)) {
      i += 1
    } else {
      j += 1
    }
  }
  return pairs
}

/** Past this many line pairs the table would be too large, and the diff shows whole texts. */
const MAX_LINE_PAIRS = 4_000_000

/** Whether two texts are too long to compare line by line. */
export function tooLongToCompare(before: string, after: string): boolean {
  return before.split('\n').length * after.split('\n').length > MAX_LINE_PAIRS
}

/** Two texts compared line by line. */
export function diffLines(before: string, after: string): readonly DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length * b.length > MAX_LINE_PAIRS) {
    return [
      ...a.map((text): DiffLine => ({ kind: 'removed', text })),
      ...b.map((text): DiffLine => ({ kind: 'added', text })),
    ]
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  for (const [nextA, nextB] of [...commonPairs(a, b), [a.length, b.length] as const]) {
    for (; i < nextA; i += 1) lines.push({ kind: 'removed', text: a[i] ?? '' })
    for (; j < nextB; j += 1) lines.push({ kind: 'added', text: b[j] ?? '' })
    if (nextA < a.length) lines.push({ kind: 'same', text: a[nextA] ?? '' })
    i = nextA + 1
    j = nextB + 1
  }
  return lines
}

/** How many bytes two texts share from the front, counted in UTF-8. */
export function sharedPrefixBytes(before: string, after: string): number {
  const a = new TextEncoder().encode(before)
  const b = new TextEncoder().encode(after)
  const limit = Math.min(a.length, b.length)
  let at = 0
  while (at < limit && a[at] === b[at]) at += 1
  return at
}

/** The recorded settings two requests can differ in, read as comparable text. */
function settingsOf(request: RebuiltRequest): Readonly<Record<string, string>> {
  const record = request.record
  return {
    model: record.model,
    providerId: record.providerId,
    modelSettings: JSON.stringify(record.modelSettings),
    toolChoice: JSON.stringify(record.toolChoice ?? null),
    replySchema: JSON.stringify(record.replySchema ?? null),
    assemblyPolicy: record.assemblyPolicy,
    rendererVersion: record.rendererVersion,
    slotBlockPosition: record.slotBlockPosition,
    includeDate: String(record.includeDate),
    dataNotice: String(record.dataNotice),
  }
}

/** Compares the request `before` sent with the one `after` sent. */
export function diffRequests(before: RebuiltRequest, after: RebuiltRequest): RequestDiff {
  const a = before.blocks.map(signature)
  const b = after.blocks.map(signature)
  const changes: BlockChange[] = []
  let i = 0
  let j = 0
  const flush = (untilA: number, untilB: number): void => {
    // Between two shared blocks, a block on each side at the same place is one
    // block rewritten. Whatever is left over on either side was removed or added.
    while (i < untilA && j < untilB) {
      const was = before.blocks[i]
      const now = after.blocks[j]
      if (was === undefined || now === undefined) break
      if (was.region !== now.region || was.role !== now.role) break
      changes.push({
        status: 'changed',
        before: was,
        after: now,
        lines: diffLines(blockText(was), blockText(now)),
        ...(tooLongToCompare(blockText(was), blockText(now)) ? { wholeText: true as const } : {}),
      })
      i += 1
      j += 1
    }
    for (; i < untilA; i += 1) {
      const was = before.blocks[i]
      if (was !== undefined) changes.push({ status: 'removed', before: was })
    }
    for (; j < untilB; j += 1) {
      const now = after.blocks[j]
      if (now !== undefined) changes.push({ status: 'added', after: now })
    }
  }
  for (const [sameA, sameB] of commonPairs(a, b)) {
    flush(sameA, sameB)
    const was = before.blocks[sameA]
    const now = after.blocks[sameB]
    if (was !== undefined && now !== undefined) {
      changes.push({ status: 'same', before: was, after: now })
    }
    i = sameA + 1
    j = sameB + 1
  }
  flush(before.blocks.length, after.blocks.length)

  const shared = sharedPrefixBytes(before.body, after.body)
  const beforeBytes = new TextEncoder().encode(before.body).length
  const afterBytes = new TextEncoder().encode(after.body).length
  const firstChanged = changes.findIndex((change) => change.status !== 'same')
  const wasSettings = settingsOf(before)
  const nowSettings = settingsOf(after)
  return {
    identical: before.body === after.body,
    sharedPrefixBytes: shared,
    beforeBytes,
    afterBytes,
    blocks: changes,
    ...(firstChanged < 0 ? {} : { firstChangedBlock: firstChanged }),
    toolsChanged: JSON.stringify(before.tools) !== JSON.stringify(after.tools),
    settingsChanged: Object.keys(nowSettings).filter(
      (field) => wasSettings[field] !== nowSettings[field],
    ),
  }
}
