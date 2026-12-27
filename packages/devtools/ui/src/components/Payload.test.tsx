/** A recorded text's heading, which opens and shuts it. */

import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import type { ContentSummary } from '../../../dist/advanced.js'
import { Payload } from './Payload.jsx'

afterEach(cleanup)

const TEXT = '{"city":"Oslo","days":3}'
const PART: ContentSummary = {
  kind: 'inline',
  mediaType: 'application/json',
  tags: [],
  hash: 'sha256:a',
  bytes: TEXT.length,
  text: TEXT,
}

describe('a recorded text', () => {
  it('starts shut with one line of the text, and its heading opens and shuts it', () => {
    const { container } = render(() => <Payload parts={[PART]} label="arguments" />)
    const heading = container.querySelector<HTMLElement>('.payload-label')
    if (heading === null) throw new Error('no heading')
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('.payload-preview')?.textContent).toBe(TEXT)
    // Copying still works while it is shut.
    expect(container.querySelector('[aria-label^="Copy the arguments"]')).not.toBeNull()

    fireEvent.click(heading)
    expect(heading.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('pre')?.textContent).toContain('"city": "Oslo"')
    expect(container.querySelector('.payload-preview')).toBeNull()

    fireEvent.click(heading)
    expect(container.querySelector('pre')).toBeNull()
  })
})
