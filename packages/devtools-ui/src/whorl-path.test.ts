import { describe, expect, it } from 'vitest'
import favicon from '../public/whorl.svg?raw'
import { WHORL_PATH } from './whorl-path.js'

describe('the whorl', () => {
  it('is the same line on the page and in the browser tab', () => {
    expect(favicon).toContain(`d="${WHORL_PATH}"`)
  })

  it('closes, so it fills', () => {
    expect(WHORL_PATH.startsWith('M')).toBe(true)
    expect(WHORL_PATH.endsWith('Z')).toBe(true)
  })
})
