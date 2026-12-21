/**
 * The tools a request offered, as the Request tab lists them.
 */

import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import { laidOut, ToolsOffered } from './RequestTab.jsx'

const schema = { type: 'object', properties: {}, additionalProperties: false }

describe('the tools a request offered', () => {
  it('marks a strict tool with a strict chip, and only that tool', () => {
    const { container } = render(() => (
      <ToolsOffered
        tools={[
          {
            name: 'get_forecast',
            description: 'The forecast for a city.',
            inputSchema: schema,
            strict: true,
          },
          { name: 'clock', description: 'Reads the time.', inputSchema: schema },
        ]}
      />
    ))
    const summary = container.querySelector('summary')
    if (summary === null) throw new Error('no tools fold')
    fireEvent.click(summary)
    const names = [...container.querySelectorAll('.ctx-msg')].map((row) =>
      row.querySelector('.ctx-text')?.textContent?.trim(),
    )
    expect(names).toStrictEqual(['get_forecast strict', 'clock'])
    expect(container.querySelectorAll('.chip')).toHaveLength(1)
  })

  it('lists a tool a skill held back after the offered ones, greyed out with its skill', () => {
    const { container } = render(() => (
      <ToolsOffered
        tools={[{ name: 'load_skill', description: 'Loads a skill.', inputSchema: schema }]}
        held={[{ name: 'find_shelter', skills: ['storm-safety'] }]}
      />
    ))
    const summary = container.querySelector('summary')
    if (summary === null) throw new Error('no tools fold')
    expect(summary.textContent).toBe('tools · 1 offered · 1 held back')
    fireEvent.click(summary)
    const held = container.querySelector('.held-tool')
    expect(held?.textContent).toContain('find_shelter')
    expect(held?.textContent).toContain('Offered once this skill is loaded: storm-safety')
  })
})

describe('laidOut', () => {
  const photo = 'A'.repeat(400)

  it('shows file bytes as a marker with their size', () => {
    const body = JSON.stringify({
      content: [
        { type: 'image', source: { data: photo } },
        { type: 'input_image', image_url: `data:image/png;base64,${photo}` },
      ],
    })
    const shown = laidOut(body)
    expect(shown).not.toContain(photo)
    expect(shown).toContain('"data": "[base64, 300 B: see exact bytes]"')
    expect(shown).toContain('"image_url": "data:image/png;base64,[base64, 300 B: see exact bytes]"')
  })

  it('leaves words and short strings as they are', () => {
    const words = 'The quick brown fox. '.repeat(20)
    const shown = laidOut(JSON.stringify({ text: words, id: 'abc' }))
    expect(shown).toContain(words)
    expect(shown).toContain('"id": "abc"')
  })

  it('shows a body that is not JSON as it stands', () => {
    expect(laidOut('not json')).toBe('not json')
  })
})
