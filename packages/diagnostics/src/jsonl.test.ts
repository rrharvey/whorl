import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { traceId } from '@rrharvey/whorl-events'
import { afterEach, describe, expect, it } from 'vitest'
import { JsonlDiagnosticSink, readJsonlTail } from './jsonl.js'
import type { DiagnosticRecord } from './record.js'

const directories: string[] = []

afterEach(async () => {
  for (const directory of directories) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- teardown, one at a time
    await rm(directory, { recursive: true, force: true })
  }
  directories.length = 0
})

async function newPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'whorl-diagnostics-'))
  directories.push(directory)
  return join(directory, 'nested', 'diagnostics.jsonl')
}

function measurement(value: number): DiagnosticRecord {
  return {
    kind: 'measurement',
    name: 'client.ttft.ms',
    value,
    source: 'client',
    at: 1000 + value,
    severity: 'info',
  }
}

/** One line back into an object, checked rather than asserted. */
function parsed(line: string | undefined): Record<string, unknown> {
  if (line === undefined) throw new Error('wanted a line, and there was none')
  const value: unknown = JSON.parse(line)
  if (typeof value !== 'object' || value === null) throw new Error(`not an object: ${line}`)
  return { ...value }
}

/** One number off a record whose type the file does not carry. */
function numberField(record: unknown, name: string): number {
  if (typeof record !== 'object' || record === null || !(name in record)) {
    throw new Error(`no ${name} on ${JSON.stringify(record)}`)
  }
  const value: unknown = { ...record }[name]
  if (typeof value !== 'number') throw new Error(`${name} is not a number`)
  return value
}

describe('JsonlDiagnosticSink', () => {
  it('writes one JSON object per line', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path })

    sink.emit(measurement(1))
    sink.emit(measurement(2))
    await sink.close()

    const lines = (await readFile(path, 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(parsed(lines[0])).toMatchObject({ kind: 'measurement', value: 1 })
  })

  it('creates the directory it was pointed at', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path })
    sink.emit(measurement(1))
    await sink.close()
    expect((await stat(path)).isFile()).toBe(true)
  })

  /**
   * The reason this is a file and not a SQLite table. `emit` returns before
   * anything touches the disk, so a slow disk can never put latency in the
   * middle of a model call.
   */
  it('returns from emit without writing anything', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 100 })

    sink.emit(measurement(1))
    await expect(readFile(path, 'utf8')).rejects.toThrow(/ENOENT/)

    await sink.close()
    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(1)
  })

  it('writes without being asked once a batch fills', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 2 })

    sink.emit(measurement(1))
    sink.emit(measurement(2))
    await sink.flush()

    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(2)
    await sink.close()
  })

  it('keeps the order records arrived in', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 2 })

    for (let index = 0; index < 20; index += 1) sink.emit(measurement(index))
    await sink.close()

    const values = (await readFile(path, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => numberField(parsed(line), 'value'))
    expect(values).toStrictEqual(Array.from({ length: 20 }, (_unused, index) => index))
  })

  /**
   * An `Error` serializes to `{}`, which would leave the most useful field of
   * the most important record kind silently blank.
   */
  it('writes an error rather than an empty object', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path })

    sink.emit({
      kind: 'fault',
      at: 1,
      severity: 'error',
      traceId: traceId('trace_1'),
      detail: { kind: 'sink-threw', message: 'the client went away' },
      error: new Error('the client went away', { cause: new Error('socket closed') }),
    })
    await sink.close()

    const record = parsed((await readFile(path, 'utf8')).trim())
    expect(record).toMatchObject({
      error: {
        name: 'Error',
        message: 'the client went away',
        cause: { message: 'socket closed' },
      },
    })
    expect(JSON.stringify(record)).toContain('stack')
  })

  it('rotates when the file passes its size, and keeps a bounded number', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 1, maxBytes: 200, keepFiles: 2 })

    for (let index = 0; index < 40; index += 1) {
      sink.emit(measurement(index))
      // One at a time, so each write sees the size the last one left.
      // oxlint-disable-next-line eslint/no-await-in-loop
      await sink.flush()
    }
    await sink.close()

    expect((await stat(`${path}.1`)).isFile()).toBe(true)
    expect((await stat(`${path}.2`)).isFile()).toBe(true)
    await expect(stat(`${path}.3`)).rejects.toThrow(/ENOENT/)
  })

  /**
   * A destination falling behind must not grow until the process dies. Dropping
   * is what best effort means when the alternative is an outage.
   */
  it('drops the oldest records rather than growing without limit', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 10_000, maxBuffered: 5 })

    for (let index = 0; index < 12; index += 1) sink.emit(measurement(index))
    expect(sink.dropped).toBe(7)

    await sink.close()
    const values = (await readFile(path, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => numberField(parsed(line), 'value'))
    expect(values).toStrictEqual([7, 8, 9, 10, 11])
  })

  it('drops records after it is closed', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path })
    sink.emit(measurement(1))
    await sink.close()

    sink.emit(measurement(2))
    await sink.flush()

    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(1)
  })

  it('reports a write it could not do, since nothing else will', async () => {
    const errors: unknown[] = []
    // A directory where the file should be, so the append cannot succeed.
    const directory = await mkdtemp(join(tmpdir(), 'whorl-diagnostics-'))
    directories.push(directory)
    const sink = new JsonlDiagnosticSink({
      path: directory,
      onError: (error) => errors.push(error),
    })

    sink.emit(measurement(1))
    await sink.close()

    expect(errors).toHaveLength(1)
  })
})

describe('readJsonlTail', () => {
  it('reads back the last records, oldest first', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 1 })
    for (let index = 0; index < 10; index += 1) sink.emit(measurement(index))
    await sink.close()

    const records = await readJsonlTail(path, 3)
    expect(records.map((record) => numberField(record, 'value'))).toStrictEqual([7, 8, 9])
  })

  it('returns nothing when the file is not there', async () => {
    expect(await readJsonlTail(join(tmpdir(), 'whorl-nothing-here.jsonl'))).toStrictEqual([])
  })

  it('skips a line it cannot parse rather than refusing the rest', async () => {
    const path = await newPath()
    const sink = new JsonlDiagnosticSink({ path, batchSize: 1 })
    sink.emit(measurement(1))
    await sink.close()

    const { appendFile } = await import('node:fs/promises')
    await appendFile(path, '{"half-written"\n', 'utf8')

    expect(await readJsonlTail(path)).toHaveLength(1)
  })
})
