/**
 * Lays JSON text out to read, changing nothing but the space between its
 * parts.
 *
 * The text is walked a character at a time and never parsed and printed again.
 * Parsing would round a long number, drop a key that appears twice and rewrite
 * an escaped character, and a developer comparing this with what the model
 * wrote would be looking at something else.
 *
 * Framework-free and unit-tested.
 */

export type JsonPieceKind = 'key' | 'str' | 'num' | 'bool' | 'null' | 'punct' | 'space'

/** A stretch of the laid-out text, with what it is, so a view can color it. */
export interface JsonPiece {
  readonly kind: JsonPieceKind
  readonly text: string
}

const SPACE = /\s/
const LITERAL_END = /[\s,\]}]/

function literalKind(text: string): JsonPieceKind {
  if (text === 'true' || text === 'false') return 'bool'
  return text === 'null' ? 'null' : 'num'
}

/** Whether the text is a JSON object or array. A lone string or number reads best as it stands. */
export function isJsonTree(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

/**
 * The text laid out two spaces to a level, in pieces. `undefined` when it is
 * not a JSON object or array. Joining the pieces gives the laid-out text, and
 * taking the added space out gives back every other character as it was.
 */
export function layOutJson(text: string): readonly JsonPiece[] | undefined {
  if (!isJsonTree(text)) return undefined
  const pieces: JsonPiece[] = []
  let depth = 0
  let at = 0
  const push = (kind: JsonPieceKind, words: string): void => {
    pieces.push({ kind, text: words })
  }
  const newLine = (): void => push('space', `\n${'  '.repeat(depth)}`)
  const skipSpace = (): void => {
    while (at < text.length && SPACE.test(text[at] ?? '')) at += 1
  }
  while (at < text.length) {
    skipSpace()
    const char = text[at]
    if (char === undefined) break
    if (char === '"') {
      const from = at
      at += 1
      while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1
      at += 1
      const word = text.slice(from, at)
      skipSpace()
      push(text[at] === ':' ? 'key' : 'str', word)
      continue
    }
    if (char === '{' || char === '[') {
      push('punct', char)
      at += 1
      skipSpace()
      // An empty object or list stays on one line.
      if (text[at] === '}' || text[at] === ']') {
        push('punct', text[at] ?? '')
        at += 1
        continue
      }
      depth += 1
      newLine()
      continue
    }
    if (char === '}' || char === ']') {
      depth -= 1
      newLine()
      push('punct', char)
      at += 1
      continue
    }
    if (char === ',') {
      push('punct', char)
      newLine()
      at += 1
      continue
    }
    if (char === ':') {
      push('punct', char)
      push('space', ' ')
      at += 1
      continue
    }
    const from = at
    while (at < text.length && !LITERAL_END.test(text[at] ?? '')) at += 1
    const word = text.slice(from, at)
    push(literalKind(word), word)
  }
  return pieces
}
