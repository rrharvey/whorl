import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CopyButton } from './CopyButton.jsx'

describe('CopyButton', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.useFakeTimers()
    writeText.mockReset()
    writeText.mockResolvedValue()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('copies its text, says so, and goes back to its label', async () => {
    render(() => <CopyButton text="c19eaeb5" label="Copy conversation id" />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy conversation id' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(writeText).toHaveBeenCalledWith('c19eaeb5')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()

    await vi.advanceTimersByTimeAsync(1300)
    expect(screen.getByRole('button', { name: 'Copy conversation id' })).toBeTruthy()
  })

  it('stays as it was when the browser refuses the copy', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(() => <CopyButton text="c19eaeb5" label="Copy conversation id" />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy conversation id' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(screen.getByRole('button', { name: 'Copy conversation id' })).toBeTruthy()
  })
})
