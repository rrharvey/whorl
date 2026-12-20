import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown } from './markdown.js'

const text = (value: string) => ({ kind: 'text', text: value })

describe('parseMarkdown', () => {
  it('reads headings and paragraphs', () => {
    expect(parseMarkdown('## Forecast\n\nClear until two.\nCloud after.')).toEqual([
      { kind: 'heading', level: 2, children: [text('Forecast')] },
      { kind: 'paragraph', children: [text('Clear until two. Cloud after.')] },
    ])
  })

  it('reads a list with a nested list and checkboxes', () => {
    const [list] = parseMarkdown('- [x] gloves\n- [ ] thermos\n  - full\n- lamp')
    expect(list).toEqual({
      kind: 'list',
      ordered: false,
      items: [
        { checked: true, blocks: [{ kind: 'paragraph', children: [text('gloves')] }] },
        {
          checked: false,
          blocks: [
            { kind: 'paragraph', children: [text('thermos')] },
            {
              kind: 'list',
              ordered: false,
              items: [{ blocks: [{ kind: 'paragraph', children: [text('full')] }] }],
            },
          ],
        },
        { blocks: [{ kind: 'paragraph', children: [text('lamp')] }] },
      ],
    })
  })

  it('keeps where an ordered list starts', () => {
    const [list] = parseMarkdown('3. three\n4. four')
    expect(list).toMatchObject({ kind: 'list', ordered: true, start: 3 })
  })

  it('ends a paragraph where a list begins', () => {
    const blocks = parseMarkdown('Pack these:\n- gloves\n- lamp')
    expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'list'])
  })

  it('reads a code block and leaves its text alone', () => {
    expect(parseMarkdown('```ts\nconst a = **b**\n```\nafter')).toEqual([
      { kind: 'code', lang: 'ts', text: 'const a = **b**' },
      { kind: 'paragraph', children: [text('after')] },
    ])
  })

  it('treats a code block nobody closed as code to the end', () => {
    expect(parseMarkdown('```\nstill arriving')).toEqual([{ kind: 'code', text: 'still arriving' }])
  })

  it('reads a table', () => {
    const [table] = parseMarkdown('| | Morning |\n|---|---|\n| Sky | **Clear** |')
    expect(table).toEqual({
      kind: 'table',
      head: [[], [text('Morning')]],
      rows: [[[text('Sky')], [{ kind: 'strong', children: [text('Clear')] }]]],
    })
  })

  it('reads a quote and a rule', () => {
    expect(parseMarkdown('> said\n\n---')).toEqual([
      { kind: 'quote', blocks: [{ kind: 'paragraph', children: [text('said')] }] },
      { kind: 'rule' },
    ])
  })
})

describe('parseInline', () => {
  it('reads code, bold, italics and links', () => {
    expect(parseInline('a `b` **c** *d* [e](https://example.com/x)')).toEqual([
      text('a '),
      { kind: 'code', text: 'b' },
      text(' '),
      { kind: 'strong', children: [text('c')] },
      text(' '),
      { kind: 'em', children: [text('d')] },
      text(' '),
      { kind: 'link', href: 'https://example.com/x', children: [text('e')] },
    ])
  })

  it('leaves an underscore inside a word alone', () => {
    expect(parseInline('snake_case_name and 2 * 3 * 4')).toEqual([
      text('snake_case_name and 2 * 3 * 4'),
    ])
  })

  it('refuses a link that does not point at the web', () => {
    expect(parseInline('[click](javascript:alert(1))')).toEqual([text('click)')])
    expect(parseInline('[click](data:text/html,x)')).toEqual([text('click')])
  })

  it('keeps markup in a reply as characters', () => {
    expect(parseInline('<script>alert(1)</script>')).toEqual([text('<script>alert(1)</script>')])
  })

  it('turns a picture into a link and fetches nothing', () => {
    expect(parseInline('![map](https://example.com/m.png)')).toEqual([
      { kind: 'link', href: 'https://example.com/m.png', children: [text('map')] },
    ])
  })

  it('breaks a line only where two spaces ask for it', () => {
    expect(parseInline('one  \ntwo\nthree')).toEqual([
      text('one'),
      { kind: 'break' },
      text('two three'),
    ])
  })
})
