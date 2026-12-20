/**
 * Reads Markdown into a tree of plain objects, so the chat can draw a model's
 * reply as headings, lists and tables.
 *
 * The parser never produces HTML. It produces objects, and `Markdown.tsx`
 * builds one element per object and puts every word in a text node. Model
 * output therefore cannot become markup, whatever it holds. A `<script>` tag in
 * a reply is a run of characters here, and it reaches the screen as those
 * characters.
 *
 * It covers what a model writes in practice: headings, paragraphs, lists with
 * nesting and checkboxes, code blocks, quotes, tables, rules, and inline code,
 * bold, italics and links. Anything it does not recognise stays as the text it
 * was. Framework-free and unit-tested.
 */

export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly Inline[] }
  | { readonly kind: 'em'; readonly children: readonly Inline[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly Inline[] }
  | { readonly kind: 'break' }

export interface ListItem {
  /** Set on a checkbox item, `- [ ]` or `- [x]`. Absent on an ordinary item. */
  readonly checked?: boolean
  readonly blocks: readonly Block[]
}

export type Block =
  | { readonly kind: 'heading'; readonly level: number; readonly children: readonly Inline[] }
  | { readonly kind: 'paragraph'; readonly children: readonly Inline[] }
  | { readonly kind: 'code'; readonly lang?: string; readonly text: string }
  | { readonly kind: 'quote'; readonly blocks: readonly Block[] }
  | {
      readonly kind: 'list'
      readonly ordered: boolean
      /** The number an ordered list starts at, when it is not 1. */
      readonly start?: number
      readonly items: readonly ListItem[]
    }
  | {
      readonly kind: 'table'
      readonly head: readonly (readonly Inline[])[]
      readonly rows: readonly (readonly (readonly Inline[])[])[]
    }
  | { readonly kind: 'rule' }

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?/
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/
const TASK = /^\[([ xX])\]\s+/

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replaceAll('\r\n', '\n').split('\n'))
}

const blank = (line: string | undefined): boolean => line === undefined || line.trim() === ''

/** A line that opens something other than a paragraph, so a paragraph ends before it. */
function opensBlock(line: string): boolean {
  return (
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST.test(line)
  )
}

function parseBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at] ?? ''
    if (blank(line)) {
      at += 1
      continue
    }

    const fence = FENCE.exec(line)
    if (fence !== null) {
      const marker = fence[1] ?? '```'
      const body: string[] = []
      at += 1
      // A fence nobody closed runs to the end. A reply still streaming in looks
      // like this, and the half-written block should already read as code.
      while (at < lines.length && !(lines[at] ?? '').trimStart().startsWith(marker)) {
        body.push(lines[at] ?? '')
        at += 1
      }
      at += 1
      const lang = fence[2] ?? ''
      blocks.push({ kind: 'code', ...(lang === '' ? {} : { lang }), text: body.join('\n') })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading !== null) {
      blocks.push({
        kind: 'heading',
        level: (heading[1] ?? '#').length,
        children: parseInline(heading[2] ?? ''),
      })
      at += 1
      continue
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' })
      at += 1
      continue
    }

    if (QUOTE.test(line)) {
      const body: string[] = []
      while (at < lines.length && QUOTE.test(lines[at] ?? '')) {
        body.push((lines[at] ?? '').replace(QUOTE, ''))
        at += 1
      }
      blocks.push({ kind: 'quote', blocks: parseBlocks(body) })
      continue
    }

    if (line.includes('|') && TABLE_RULE.test(lines[at + 1] ?? '') && lines[at + 1] !== '') {
      const head = cells(line)
      const rows: Inline[][][] = []
      at += 2
      while (at < lines.length && !blank(lines[at]) && (lines[at] ?? '').includes('|')) {
        rows.push(cells(lines[at] ?? ''))
        at += 1
      }
      blocks.push({ kind: 'table', head, rows })
      continue
    }

    const item = LIST.exec(line)
    if (item !== null) {
      const [list, next] = parseList(lines, at)
      blocks.push(list)
      at = next
      continue
    }

    const words: string[] = [line.trim()]
    at += 1
    while (at < lines.length && !blank(lines[at]) && !opensBlock(lines[at] ?? '')) {
      words.push((lines[at] ?? '').trim())
      at += 1
    }
    blocks.push({ kind: 'paragraph', children: parseInline(words.join('\n')) })
  }
  return blocks
}

/** One table row, split on its bars. A bar inside inline code still splits, which is rare enough. */
function cells(line: string): Inline[][] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  return row.split(/(?<!\\)\|/).map((cell) => parseInline(cell.trim().replaceAll('\\|', '|')))
}

const indentOf = (line: string): number => line.length - line.trimStart().length

/**
 * One list, starting at `from`. An item owns every following line indented past
 * its marker, so a nested list or a second paragraph stays inside it.
 */
function parseList(lines: readonly string[], from: number): [Block, number] {
  const first = LIST.exec(lines[from] ?? '')
  const base = (first?.[1] ?? '').length
  const ordered = /\d/.test(first?.[2] ?? '')
  const start = ordered ? Number.parseInt(first?.[2] ?? '1', 10) : 1
  const items: ListItem[] = []
  let at = from

  while (at < lines.length) {
    const opened = LIST.exec(lines[at] ?? '')
    if (opened === null || (opened[1] ?? '').length > base + 1) break
    if (/\d/.test(opened[2] ?? '') !== ordered) break

    let head = opened[3] ?? ''
    const task = TASK.exec(head)
    if (task !== null) head = head.slice(task[0].length)
    const body: string[] = [head]
    at += 1

    while (at < lines.length) {
      const line = lines[at] ?? ''
      if (blank(line)) {
        // A blank line stays in the item only when indented text follows it.
        const after = lines[at + 1]
        if (after === undefined || blank(after) || indentOf(after) <= base) break
        body.push('')
        at += 1
        continue
      }
      if (indentOf(line) <= base) break
      // Indented past the marker: the item's own. Two columns come off, so a
      // nested marker lands at the left edge for the parse below.
      body.push(line.slice(Math.min(indentOf(line), base + 2)))
      at += 1
    }

    items.push({
      ...(task === null ? {} : { checked: task[1] !== ' ' }),
      blocks: parseBlocks(body),
    })
    // Blank lines between items do not end the list.
    let ahead = at
    while (ahead < lines.length && blank(lines[ahead])) ahead += 1
    const nextItem = LIST.exec(lines[ahead] ?? '')
    if (nextItem !== null && (nextItem[1] ?? '').length <= base + 1) at = ahead
  }

  return [{ kind: 'list', ordered, ...(ordered && start !== 1 ? { start } : {}), items }, at]
}

/**
 * Where a link may point. Anything else, `javascript:` above all, is refused,
 * and the link's words are shown as plain text.
 */
function safeHref(href: string): string | undefined {
  const trimmed = href.trim()
  return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : undefined
}

const PUNCTUATION = /[!-/:-@[-`{-~]/

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  let buffer = ''
  const flush = (): void => {
    if (buffer !== '') out.push({ kind: 'text', text: buffer })
    buffer = ''
  }
  let at = 0

  while (at < source.length) {
    const char = source[at] ?? ''
    const next = source[at + 1] ?? ''

    if (char === '\\' && PUNCTUATION.test(next)) {
      buffer += next
      at += 2
      continue
    }

    if (char === '\n') {
      // Two spaces or a backslash before the line end ask for a real break.
      // Any other line end inside a paragraph is only wrapping.
      if (buffer.endsWith('  ') || buffer.endsWith('\\')) {
        buffer = buffer.replace(/( {2,}|\\)$/, '')
        flush()
        out.push({ kind: 'break' })
      } else {
        buffer += ' '
      }
      at += 1
      continue
    }

    if (char === '`') {
      let ticks = 1
      while (source[at + ticks] === '`') ticks += 1
      const marker = '`'.repeat(ticks)
      const close = source.indexOf(marker, at + ticks)
      if (close >= 0) {
        flush()
        const inner = source.slice(at + ticks, close)
        out.push({
          kind: 'code',
          text:
            inner.length > 2 && inner.startsWith(' ') && inner.endsWith(' ')
              ? inner.slice(1, -1)
              : inner,
        })
        at = close + ticks
        continue
      }
    }

    if ((char === '*' || char === '_') && next === char) {
      const close = source.indexOf(char + char, at + 2)
      if (close > at + 2 && source[at + 2] !== ' ') {
        flush()
        out.push({ kind: 'strong', children: parseInline(source.slice(at + 2, close)) })
        at = close + 2
        continue
      }
    }

    if (char === '*' || char === '_') {
      const close = closeOfEmphasis(source, at, char)
      if (close >= 0) {
        flush()
        out.push({ kind: 'em', children: parseInline(source.slice(at + 1, close)) })
        at = close + 1
        continue
      }
    }

    if (char === '[' || (char === '!' && next === '[')) {
      const open = char === '!' ? at + 1 : at
      const link = readLink(source, open)
      if (link !== undefined) {
        const href = safeHref(link.href)
        if (href === undefined) {
          buffer += link.label
        } else {
          flush()
          // A picture is shown as a link to it. The dev tools never fetch a
          // file because a model's reply named one.
          out.push({ kind: 'link', href, children: parseInline(link.label) })
        }
        at = link.end
        continue
      }
    }

    if (char === '<') {
      const close = source.indexOf('>', at)
      const href = close < 0 ? undefined : safeHref(source.slice(at + 1, close))
      if (href !== undefined && !/\s/.test(href)) {
        flush()
        out.push({ kind: 'link', href, children: [{ kind: 'text', text: href }] })
        at = close + 1
        continue
      }
    }

    buffer += char
    at += 1
  }
  flush()
  return out
}

/**
 * Where a single `*` or `_` opened at `from` closes, or -1 when it is only a
 * character. An underscore inside a word, as in `snake_case_name`, never opens
 * or closes anything.
 */
function closeOfEmphasis(source: string, from: number, mark: string): number {
  const after = source[from + 1]
  if (after === undefined || /\s/.test(after)) return -1
  if (mark === '_' && /\w/.test(source[from - 1] ?? '')) return -1
  for (let at = from + 1; at < source.length; at += 1) {
    if (source[at] === '\\') {
      at += 1
      continue
    }
    if (source[at] !== mark) continue
    if (source[at + 1] === mark) {
      // A doubled mark is bold inside the italics. Step over both of its ends.
      const strongClose = source.indexOf(mark + mark, at + 2)
      if (strongClose < 0) return -1
      at = strongClose + 1
      continue
    }
    if (/\s/.test(source[at - 1] ?? ' ')) continue
    if (mark === '_' && /\w/.test(source[at + 1] ?? '')) continue
    return at > from + 1 ? at : -1
  }
  return -1
}

/** `[label](href)` starting at the `[`, or nothing when the shape is not all there. */
function readLink(
  source: string,
  open: number,
): { readonly label: string; readonly href: string; readonly end: number } | undefined {
  let depth = 0
  let close = -1
  for (let at = open; at < source.length; at += 1) {
    const char = source[at]
    if (char === '\\') at += 1
    else if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        close = at
        break
      }
    }
  }
  if (close < 0 || source[close + 1] !== '(') return undefined
  const end = source.indexOf(')', close + 2)
  if (end < 0) return undefined
  // A title after the address, `(url "title")`, is dropped.
  const href =
    source
      .slice(close + 2, end)
      .trim()
      .split(/\s+/)[0] ?? ''
  return { label: source.slice(open + 1, close), href, end: end + 1 }
}
