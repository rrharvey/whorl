import { describe, expect, it } from 'vitest'
import type { ReadOnlyTool } from './declaration.js'
import type { OfflineEvalSpec } from './eval.js'
import {
  NO_TOOLS,
  parseArguments,
  ToolError,
  toolRegistry,
  type ReadOnlyToolHandler,
} from './execute.js'
import {
  FRAMEWORK_SUSPENSION_TIMEOUT_MS,
  idempotencyKey,
  suspensionTimeoutMs,
} from './idempotency.js'

const READ: ReadOnlyTool = {
  name: 'read_file',
  description: 'Read a file from disk',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

const READ_EVAL: OfflineEvalSpec = {
  identityFields: ['path'],
  incidentalFields: [],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

const handler = (declaration: ReadOnlyTool = READ): ReadOnlyToolHandler => ({
  declaration,
  run: () => ({ content: 'ok' }),
})

describe('toolRegistry', () => {
  it('finds a handler by name and keeps declaration order', () => {
    const other = { ...READ, name: 'write_file' }
    const registry = toolRegistry([handler(other), handler()])
    expect(registry.get('read_file')?.declaration.name).toBe('read_file')
    expect(registry.declarations.map((tool) => tool.name)).toStrictEqual([
      'write_file',
      'read_file',
    ])
  })

  it('answers undefined for a name the model invented', () => {
    expect(toolRegistry([handler()]).get('rm_rf')).toBeUndefined()
  })

  it('refuses two tools with the same name', () => {
    // Last-one-wins would be invisible in exactly the case that matters: same
    // name, same schema, different effect.
    expect(() => toolRegistry([handler(), handler()])).toThrow(/two tools/)
  })

  it('refuses a strict tool with an open object, naming the tool and the object', () => {
    // The provider would refuse every request that offered it, so this is a
    // startup error.
    expect(() => toolRegistry([handler({ ...READ, strict: true })])).toThrow(
      /strict tool read_file has an open object:\n- inputSchema is an object/,
    )
  })

  it('accepts a strict tool whose objects are closed', () => {
    const closed = { type: 'object', properties: {}, additionalProperties: false }
    expect(() =>
      toolRegistry([handler({ ...READ, strict: true, inputSchema: closed })]),
    ).not.toThrow()
  })

  it('has an empty registry for a run with no tools', () => {
    expect(NO_TOOLS.declarations).toStrictEqual([])
  })

  it('carries an eval spec through, and leaves it undefined when a tool opted out', () => {
    // The registry is where the spec lives, because it is the only place that
    // holds both halves. `declarations` stays declarations-only: it feeds the
    // renderer, and none of this reaches the provider.
    const registry = toolRegistry([{ ...handler(), evalSpec: READ_EVAL }])
    expect(registry.get('read_file')?.evalSpec).toBe(READ_EVAL)
    expect(registry.declarations).toStrictEqual([READ])
    expect(toolRegistry([handler()]).get('read_file')?.evalSpec).toBeUndefined()
  })
})

describe('parseArguments', () => {
  it('parses an object', () => {
    expect(parseArguments('{"path":"a.txt"}')).toStrictEqual({ ok: true, value: { path: 'a.txt' } })
  })

  it('treats empty text as no arguments', () => {
    // A tool that takes none is a real tool, and providers disagree about
    // whether they send `{}` or nothing.
    expect(parseArguments('   ')).toStrictEqual({ ok: true, value: {} })
  })

  it('reports rather than throws when the JSON never finished', () => {
    const result = parseArguments('{"path":"a.tx')
    expect(result.ok).toBe(false)
  })

  it('refuses a JSON value that is not an object', () => {
    expect(parseArguments('[1,2]').ok).toBe(false)
    expect(parseArguments('"hello"').ok).toBe(false)
  })
})

describe('ToolError', () => {
  it('carries a code worth recording, and is not retriable unless it says', () => {
    const error = new ToolError('rate-limited', 'slow down')
    expect(error.code).toBe('rate-limited')
    expect(error.retriable).toBe(false)
    expect(new ToolError('overloaded', 'later', { retriable: true }).retriable).toBe(true)
  })
})

describe('idempotencyKey', () => {
  it('is the same key for the same call, every time', () => {
    const input = { runId: 'run_1', stepIndex: 0, toolCallId: 'call_1' }
    expect(idempotencyKey(input)).toBe(idempotencyKey(input))
  })

  it('is a different key for a different step of the same run', () => {
    expect(idempotencyKey({ runId: 'run_1', stepIndex: 0, toolCallId: 'call_1' })).not.toBe(
      idempotencyKey({ runId: 'run_1', stepIndex: 1, toolCallId: 'call_1' }),
    )
  })

  it('cannot be collided by rearranging the fields', () => {
    // `run_1` + step 23 against `run_12` + step 3. A plain joiner would give
    // both the same material.
    expect(idempotencyKey({ runId: 'run_1', stepIndex: 23, toolCallId: 'c' })).not.toBe(
      idempotencyKey({ runId: 'run_12', stepIndex: 3, toolCallId: 'c' }),
    )
  })

  it('is short and recognizable in somebody else’s logs', () => {
    expect(idempotencyKey({ runId: 'run_1', stepIndex: 0, toolCallId: 'c' })).toMatch(
      /^whorl_[0-9a-f]{32}$/,
    )
  })
})

describe('suspensionTimeoutMs', () => {
  it('takes the tool’s own answer first', () => {
    expect(suspensionTimeoutMs(5_000, 60_000)).toBe(5_000)
  })

  it('falls back to the host default, then to the framework’s', () => {
    expect(suspensionTimeoutMs(undefined, 60_000)).toBe(60_000)
    expect(suspensionTimeoutMs(undefined, undefined)).toBe(FRAMEWORK_SUSPENSION_TIMEOUT_MS)
  })
})
