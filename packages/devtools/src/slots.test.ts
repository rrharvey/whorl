import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { dataNotice, inlineText, type ProposalHook, type Resolver } from '@rharvey/whorl/run'
import { markData, proposalHookRegistry, resolverRegistry } from '@rharvey/whorl/run/advanced'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { verifyRun, stepRequest } from './context.js'
import { jsonRenderer, recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { runSlots, type SlotSource } from './slots.js'

// A made-up notes app: one slot holds the note the user pinned, by reference,
// and one holds their display settings as a value.
describe('runSlots', () => {
  let driver: SqliteDriver
  let notes: Map<string, string>

  const notesResolver: Resolver = {
    id: 'notes',
    version: '1',
    resolve(ref) {
      const text = notes.get(ref)
      if (text === undefined) return Promise.reject(new Error(`no note "${ref}"`))
      return Promise.resolve(inlineText(text))
    },
  }

  const source: SlotSource = {
    declarations: [
      {
        name: 'pinned-note',
        shape: 'register',
        member: 'ref',
        resolver: 'notes',
        scope: 'run',
        addBy: ['system'],
        removeBy: ['system'],
        onRemoved: 'silent',
      },
      {
        name: 'settings',
        shape: 'register',
        member: 'value',
        scope: 'run',
        addBy: ['system'],
        removeBy: ['system'],
        onRemoved: 'silent',
        trust: 'host',
      },
    ],
    resolvers: resolverRegistry([notesResolver]),
  }

  /** Each member as it went out: inside the tag its slot's trust calls for. */
  const NOTE_SENT = markData('pinned-note', 'eggs, flour, milk', 'external')
  const SETTINGS_SENT = markData('settings', 'units: metric', 'host')

  const loadSlots: ProposalHook = {
    id: 'load-slots',
    version: '1',
    async run(ctx) {
      if (ctx.stepIndex !== 0) return
      await ctx.propose({
        op: 'state.set',
        slot: 'pinned-note',
        scope: 'run',
        initiator: 'system',
        member: { kind: 'ref', ref: 'groceries', versionId: 'v1' },
      })
      await ctx.propose({
        op: 'state.set',
        slot: 'settings',
        scope: 'run',
        initiator: 'system',
        member: { kind: 'value', value: inlineText('units: metric') },
      })
    },
  }

  const record = (slots: SlotSource = source) =>
    recordTurn(driver, scriptedModel([{ text: 'noted' }]), 'what is on my list?', {
      slots,
      hooks: proposalHookRegistry([loadSlots]),
      slotBlockPosition: 'before',
    })

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
    notes = new Map([['groceries', 'eggs, flour, milk']])
  })

  afterEach(async () => {
    await driver.close()
  })

  it("shows a value member from the record and a ref member through the agent's resolver", async () => {
    const runId = await record()

    const report = await runSlots(driver, SCOPE, runId, source)
    expect(report.steps).toHaveLength(1)
    expect(report.steps[0]).toMatchObject({
      stepIndex: 0,
      position: 'before',
      slots: [
        {
          slot: 'pinned-note',
          members: [
            {
              member: { kind: 'ref', ref: 'groceries', versionId: 'v1' },
              // The text inside the tag the policy wrapped it in, because the
              // tag is part of what the model read.
              shown: { status: 'match', text: NOTE_SENT },
            },
          ],
        },
        {
          slot: 'settings',
          members: [{ shown: { status: 'recorded', text: SETTINGS_SENT } }],
        },
      ],
    })
  })

  it('marks a ref member whose source changed since the step, and shows what it says now', async () => {
    const runId = await record()
    notes.set('groceries', 'eggs, flour, milk, butter')

    const report = await runSlots(driver, SCOPE, runId, source)
    const [step] = report.steps
    expect(
      step !== undefined && 'slots' in step ? step.slots[0]?.members[0]?.shown : undefined,
    ).toMatchObject({
      status: 'drifted',
      text: markData('pinned-note', 'eggs, flour, milk, butter', 'external'),
    })
  })

  it('says why a ref member has no text when the resolver fails', async () => {
    const runId = await record()
    notes.clear()

    const report = await runSlots(driver, SCOPE, runId, source)
    const [step] = report.steps
    expect(
      step !== undefined && 'slots' in step ? step.slots[0]?.members[0]?.shown : undefined,
    ).toStrictEqual({ status: 'unavailable', reason: 'the resolver failed: no note "groceries"' })
  })

  it("still shows value members without the agent's slots, and says why a ref member has no text", async () => {
    const runId = await record()

    const report = await runSlots(driver, SCOPE, runId)
    const [step] = report.steps
    const slots = step !== undefined && 'slots' in step ? step.slots : []
    expect(slots[0]?.members[0]?.shown.status).toBe('unavailable')
    expect(slots[1]?.members[0]?.shown).toMatchObject({ status: 'recorded', text: SETTINGS_SENT })
  })

  it("shows a member as the slot's own renderer wrote it", async () => {
    const noteCard: NonNullable<SlotSource['declarations'][number]['memberRenderer']> = {
      id: 'note-card',
      version: '1',
      render: ({ content }) => `NOTE: ${content.kind === 'inline' ? content.data : ''}`,
    }
    const declarations = source.declarations.map((declaration) =>
      declaration.name === 'pinned-note'
        ? { ...declaration, memberRenderer: noteCard }
        : declaration,
    )
    const withRenderer: SlotSource = { ...source, declarations }
    const runId = await record(withRenderer)

    const report = await runSlots(driver, SCOPE, runId, withRenderer)
    const [step] = report.steps
    expect(
      step !== undefined && 'slots' in step ? step.slots[0]?.members[0]?.shown : undefined,
    ).toMatchObject({
      status: 'match',
      text: markData('pinned-note', 'NOTE: eggs, flour, milk', 'external'),
    })
  })

  it('lists no steps for a run that declares no slots', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')

    const report = await runSlots(driver, SCOPE, runId, source)
    expect(report.steps).toStrictEqual([])
  })

  it("rebuilds a step with slots through the agent's resolvers, and the hash matches", async () => {
    const runId = await record()

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer, slots: source })
    expect(report.status).toBe('clean')
    expect(report.steps[0]).toMatchObject({
      status: 'match',
      how: expect.stringContaining('slots'),
    })
  })

  it('reports a step with slots as unavailable without the agent, never as diverged', async () => {
    const runId = await record()

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('incomplete')
    expect(report.steps[0]).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('has no slots for that agent'),
    })
  })

  it('reports a step whose slot source changed as unavailable, never as diverged', async () => {
    const runId = await record()
    notes.set('groceries', 'eggs, flour, milk, butter')

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer, slots: source })
    expect(report.status).toBe('incomplete')
    expect(report.steps[0]).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('reads differently now'),
    })
  })

  it('reports the side each slot went on, and rebuilds a step whose slots sit on both sides', async () => {
    // The settings slot asks to go after the messages, while the agent puts
    // its slots in front.
    const split: SlotSource = {
      ...source,
      declarations: source.declarations.map((declaration) =>
        declaration.name === 'settings' ? { ...declaration, position: 'after' } : declaration,
      ),
    }
    const runId = await record(split)

    const report = await runSlots(driver, SCOPE, runId, split)
    expect(report.steps[0]).toMatchObject({
      position: 'before',
      slots: [
        { slot: 'pinned-note', position: 'before' },
        { slot: 'settings', position: 'after' },
      ],
    })

    const request = await stepRequest(driver, SCOPE, runId, 0, {
      renderer: jsonRenderer,
      slots: split,
    })
    expect(request.status).toBe('match')
    const body = request.status === 'match' ? request.body : ''
    const question = body.indexOf('what is on my list?')
    expect(body.indexOf('eggs, flour, milk')).toBeLessThan(question)
    expect(body.indexOf('units: metric')).toBeGreaterThan(question)
  })

  it("hands back a step's request as it was sent, slot block included", async () => {
    const runId = await record()

    const request = await stepRequest(driver, SCOPE, runId, 0, {
      renderer: jsonRenderer,
      slots: source,
    })
    expect(request.status).toBe('match')
    const body = request.status === 'match' ? request.body : ''
    // The fixture renderer writes each block's role and its parts' text.
    expect(body).toContain(`{"role":"user","text":${JSON.stringify(NOTE_SENT + SETTINGS_SENT)}}`)
    // The system section as sent: the agent's prompt, then the notice that
    // explains both tags, which the record does not keep.
    expect(request.status === 'match' ? request.system : []).toStrictEqual([
      'be terse',
      dataNotice({ externalData: true, hostData: true, toolResults: false }),
    ])
    // The slots went first, so the data sits ahead of the user's question.
    expect(body.indexOf('eggs, flour, milk')).toBeLessThan(body.indexOf('what is on my list?'))
  })

  it('still hands back the system section, notice and all, when a slot source has changed', async () => {
    const runId = await record()
    notes.set('groceries', 'eggs, flour, milk, butter')

    const request = await stepRequest(driver, SCOPE, runId, 0, {
      renderer: jsonRenderer,
      slots: source,
    })
    expect(request).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('reads differently now'),
    })
    // The section never reads a slot's text, so the record still gives it
    // exactly, with the part assembly added marked as such.
    const block = request.status === 'unavailable' ? request.systemBlock : undefined
    expect(block?.region).toBe('system')
    expect(block?.parts.map((part) => [part.text, part.origin])).toStrictEqual([
      ['be terse', 'config'],
      [dataNotice({ externalData: true, hostData: true, toolResults: false }), 'assembly'],
    ])
  })

  it('keeps the system section for a step another renderer sent', async () => {
    const runId = await record()

    const request = await stepRequest(driver, SCOPE, runId, 0, {
      renderer: { ...jsonRenderer, version: 'other-renderer@1' },
      slots: source,
    })
    // The policy writes the parts before any renderer runs, so the section
    // does not depend on which renderer sent the step.
    expect(request.status).toBe('unavailable')
    expect(request.status === 'unavailable' ? request.systemBlock?.parts : []).toHaveLength(2)
  })

  it('says why there is no request for a step the run never took', async () => {
    const runId = await record()

    const request = await stepRequest(driver, SCOPE, runId, 5, {
      renderer: jsonRenderer,
      slots: source,
    })
    expect(request).toStrictEqual({
      stepIndex: 5,
      status: 'unavailable',
      reason: 'the run has no step 5',
    })
  })
})
