import { conversationId, principalId, runId, tenantId } from '../events/index.js'
import type { ToolContext } from '../tools/index.js'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { StandardToolSchema } from './schema.js'
import { clientTool, tool } from './tool.js'

function context<HostContext>(host: HostContext): ToolContext<HostContext> {
  return {
    toolCallId: 'call_1',
    idempotencyKey: 'idem_1',
    scope: { tenantId: tenantId('acme'), conversationId: conversationId('conv_1') },
    runId: runId('run_1'),
    stepIndex: 0,
    principal: principalId('usr_1'),
    path: [],
    host,
    progress: () => {},
  }
}

const forecastInput = z.object({
  city: z.string().describe('The city to forecast'),
  days: z.number().int().min(1).max(7).default(1),
})

const forecast = tool({
  name: 'forecast',
  description: 'Forecasts the weather.',
  inputSchema: forecastInput,
  run: (args) => {
    expectTypeOf(args).toEqualTypeOf<{ city: string; days: number }>()
    return `${args.city} for ${args.days} day(s)`
  },
})

describe('a tool with a Standard Schema', () => {
  it('sends the model the JSON Schema the schema describes, without $schema', () => {
    expect(forecast.declaration.inputSchema).toStrictEqual({
      type: 'object',
      properties: {
        city: { type: 'string', description: 'The city to forecast' },
        days: { type: 'integer', minimum: 1, maximum: 7, default: 1 },
      },
      required: ['city'],
    })
  })

  it('hands run the parsed arguments, defaults filled in', async () => {
    await expect(forecast.run({ city: 'Oslo' }, context(undefined))).resolves.toStrictEqual({
      content: 'Oslo for 1 day(s)',
    })
  })

  it('answers arguments that fail the schema with an error result, without calling run', async () => {
    let called = false
    const strictForecast = tool({
      name: 'forecast',
      description: 'Forecasts the weather.',
      inputSchema: forecastInput,
      run: () => {
        called = true
        return 'ran'
      },
    })
    const result = await strictForecast.run({ city: 'Oslo', days: 30 }, context(undefined))
    expect(called).toBe(false)
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/^The arguments do not match the schema: days: /)
  })

  it('types the host value from an annotated context', async () => {
    const owned = tool({
      name: 'forecast',
      description: 'Forecasts the weather.',
      inputSchema: forecastInput,
      run: (args, ctx: ToolContext<{ readonly units: 'metric' | 'imperial' }>) =>
        `${args.city} in ${ctx.host.units}`,
    })
    await expect(owned.run({ city: 'Oslo' }, context({ units: 'metric' }))).resolves.toStrictEqual({
      content: 'Oslo in metric',
    })
  })

  it('describes a client-side tool from a schema too', () => {
    const confirm = clientTool({
      name: 'confirm',
      description: 'Asks the user to confirm.',
      inputSchema: z.object({ question: z.string() }),
    })
    expect(confirm.declaration.inputSchema).toMatchObject({ required: ['question'] })
  })

  it('refuses a schema that cannot describe itself as JSON Schema', () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a validating-only schema, as some libraries ship
    const validatingOnly = {
      '~standard': { version: 1, vendor: 'checks-only', validate: (value: unknown) => ({ value }) },
    } as unknown as StandardToolSchema
    expect(() =>
      tool({ name: 'x', description: 'x', inputSchema: validatingOnly, run: () => 'x' }),
    ).toThrow(/x: the checks-only schema cannot describe itself as JSON Schema/)
  })
})
