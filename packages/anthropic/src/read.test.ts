import { describe, expect, it } from 'vitest'
import { readMessagesRequest, readMessagesResponse } from './read.js'

const REQUEST = {
  model: 'small-model',
  max_tokens: 300,
  temperature: 0,
  top_p: 0.9,
  stop_sequences: ['END'],
  system: [
    { type: 'text', text: 'You summarize forecasts.' },
    { type: 'text', text: 'Answer in one line.', cache_control: { type: 'ephemeral' } },
  ],
  tools: [{ name: 'forecast', description: 'Looks up a forecast.', input_schema: {} }],
  messages: [
    { role: 'user', content: 'Will it rain in Lisbon?' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'I should look it up.', signature: 'sig' },
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'toolu_1', name: 'forecast', input: { place: 'Lisbon' } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_1',
          content: [
            { type: 'text', text: 'Sunny.' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          ],
        },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'no such place', is_error: true },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      ],
    },
  ],
}

describe('readMessagesRequest', () => {
  it('reads the system text, messages, tool names and settings', () => {
    expect(readMessagesRequest(REQUEST)).toStrictEqual({
      system: 'You summarize forecasts.\n\nAnswer in one line.',
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'Will it rain in Lisbon?' }] },
        {
          role: 'assistant',
          parts: [
            { kind: 'other', type: 'thinking' },
            { kind: 'text', text: 'Let me check.' },
            {
              kind: 'tool-call',
              toolCallId: 'toolu_1',
              name: 'forecast',
              arguments: '{"place":"Lisbon"}',
            },
          ],
        },
        {
          role: 'user',
          parts: [
            { kind: 'tool-result', toolCallId: 'toolu_1', content: 'Sunny.' },
            {
              kind: 'tool-result',
              toolCallId: 'toolu_2',
              content: 'no such place',
              isError: true,
            },
            { kind: 'other', type: 'image' },
          ],
        },
      ],
      tools: ['forecast'],
      modelSettings: { maxOutputTokens: 300, temperature: 0, topP: 0.9, stopSequences: ['END'] },
    })
  })

  it('reads the body from its JSON text, and a system prompt that is a string', () => {
    const body = JSON.stringify({ system: 'Be brief.', messages: [] })
    expect(readMessagesRequest(body)).toStrictEqual({ system: 'Be brief.', messages: [] })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(readMessagesRequest(undefined)).toBeUndefined()
    expect(readMessagesRequest('not json')).toBeUndefined()
    expect(readMessagesRequest('[1]')).toBeUndefined()
    expect(readMessagesRequest({ input: 'another API' })).toBeUndefined()
  })

  it('reads a message that is not an object as an empty user message', () => {
    expect(
      readMessagesRequest({ messages: [7, { role: 'assistant', content: [7] }] }),
    ).toStrictEqual({
      messages: [
        { role: 'user', parts: [] },
        { role: 'assistant', parts: [{ kind: 'other', type: 'number' }] },
      ],
    })
  })
})

/** The stop reason a response with this provider reason reads as. */
function reason(stop: string): string | undefined {
  return readMessagesResponse({ content: [], stop_reason: stop })?.stopReason
}

describe('readMessagesResponse', () => {
  it('reads the parts and the stop reason', () => {
    const body = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'toolu_1', name: 'forecast', input: { place: 'Lisbon' } },
      ],
      stop_reason: 'tool_use',
    }
    expect(readMessagesResponse(JSON.stringify(body))).toStrictEqual({
      parts: [
        { kind: 'text', text: 'Let me check.' },
        {
          kind: 'tool-call',
          toolCallId: 'toolu_1',
          name: 'forecast',
          arguments: '{"place":"Lisbon"}',
        },
      ],
      stopReason: 'tool-use',
    })
  })

  it('maps each stop reason, and one it has no word for to other', () => {
    expect(reason('end_turn')).toBe('end')
    expect(reason('max_tokens')).toBe('max-tokens')
    expect(reason('refusal')).toBe('refusal')
    expect(reason('something_new')).toBe('other')
    expect(readMessagesResponse({ content: [] })).toStrictEqual({ parts: [] })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(
      readMessagesResponse({ type: 'error', error: { message: 'overloaded' } }),
    ).toBeUndefined()
    expect(readMessagesResponse('{')).toBeUndefined()
  })
})
