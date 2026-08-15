import { StaleEpochError, StreamDestroyedError } from '@rharvey/whorl-log'
import { describe, expect, it } from 'vitest'
import { classifyReaderFault, classifyWriteFault, messageOf } from './fault.js'

describe('classifyWriteFault', () => {
  /**
   * The zombie case. A writer that has been replaced has its appends rejected,
   * and `storage-driver.md` says the writer halts and diagnostics says what
   * happened. This is the half that says what happened.
   */
  it('reads a rejected epoch off the error the driver throws', () => {
    const error = new StaleEpochError('12:stream/key', 3, 7)

    expect(classifyWriteFault(error)).toStrictEqual({
      kind: 'stale-epoch',
      streamKey: '12:stream/key',
      attemptedEpoch: 3,
      currentEpoch: 7,
    })
  })

  it('reads a write to a destroyed conversation', () => {
    expect(classifyWriteFault(new StreamDestroyedError('12:stream/key'))).toStrictEqual({
      kind: 'stream-destroyed',
      streamKey: '12:stream/key',
    })
  })

  it('falls back to the message for anything else', () => {
    expect(classifyWriteFault(new Error('the disk is full'))).toStrictEqual({
      kind: 'write-failed',
      message: 'the disk is full',
    })
  })

  it('copes with something thrown that is not an error', () => {
    expect(classifyWriteFault('just a string')).toStrictEqual({
      kind: 'write-failed',
      message: 'just a string',
    })
  })
})

describe('classifyReaderFault', () => {
  /**
   * Matched by shape rather than by class. Both projections hand their
   * `onError` an `unknown`, and the class lives in `packages/log`, where a duck
   * check costs nothing and survives a bundling accident that breaks
   * `instanceof`.
   */
  it('reads a record nothing could decode', () => {
    const error = Object.assign(new Error('stopped'), {
      name: 'UnreadableRecordError',
      reader: 'audit',
      seq: 41,
      issues: ['event must be an object'],
    })

    expect(classifyReaderFault(error, 'diagnostics')).toStrictEqual({
      kind: 'unreadable-record',
      reader: 'audit',
      seq: 41,
      issues: ['event must be an object'],
    })
  })

  it('names the reader when the error is something else', () => {
    expect(classifyReaderFault(new Error('the stream stopped'), 'audit')).toStrictEqual({
      kind: 'other',
      message: 'audit: the stream stopped',
    })
  })

  it('does not mistake a half-shaped object for one', () => {
    const nearly = { name: 'UnreadableRecordError', reader: 'audit' }
    expect(classifyReaderFault(nearly, 'audit')).toMatchObject({ kind: 'other' })
  })
})

describe('messageOf', () => {
  it('takes the message off an error and stringifies anything else', () => {
    expect(messageOf(new Error('gone'))).toBe('gone')
    expect(messageOf(42)).toBe('42')
    expect(messageOf(undefined)).toBe('undefined')
  })
})
