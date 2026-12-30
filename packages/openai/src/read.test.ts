import { describe, expect, it } from 'vitest'
import {
  readChatCompletionsRequest,
  readChatCompletionsResponse,
  readResponsesRequest,
  readResponsesResponse,
} from './read.js'

describe('readResponsesRequest', () => {
  it('reads the instructions, items, tool names and settings', () => {
    const body = {
      model: 'small-model',
      instructions: 'You summarize forecasts.',
      max_output_tokens: 300,
      temperature: 0.2,
      top_p: 0.9,
      tools: [{ type: 'function', name: 'forecast', parameters: {} }, { type: 'web_search' }],
      input: [
        { role: 'developer', content: 'Answer in one line.' },
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'Will it rain in Lisbon?' },
            { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
          ],
        },
        { type: 'reasoning', id: 'rs_1', summary: [] },
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'forecast',
          arguments: '{"place":"Lisbon"}',
        },
        { type: 'function_call_output', call_id: 'call_1', output: 'Sunny.' },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'No rain.' }],
        },
      ],
    }
    expect(readResponsesRequest(JSON.stringify(body))).toStrictEqual({
      system: 'You summarize forecasts.',
      messages: [
        { role: 'system', parts: [{ kind: 'text', text: 'Answer in one line.' }] },
        {
          role: 'user',
          parts: [
            { kind: 'text', text: 'Will it rain in Lisbon?' },
            { kind: 'other', type: 'input_image' },
          ],
        },
        { role: 'assistant', parts: [{ kind: 'other', type: 'reasoning' }] },
        {
          role: 'assistant',
          parts: [
            {
              kind: 'tool-call',
              toolCallId: 'call_1',
              name: 'forecast',
              arguments: '{"place":"Lisbon"}',
            },
          ],
        },
        {
          role: 'tool',
          parts: [{ kind: 'tool-result', toolCallId: 'call_1', content: 'Sunny.' }],
        },
        { role: 'assistant', parts: [{ kind: 'text', text: 'No rain.' }] },
      ],
      tools: ['forecast', 'web_search'],
      modelSettings: { maxOutputTokens: 300, temperature: 0.2, topP: 0.9 },
    })
  })

  it('reads an input that is one string as a user message', () => {
    expect(readResponsesRequest({ input: 'Hello' })).toStrictEqual({
      messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Hello' }] }],
    })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(readResponsesRequest({ messages: [] })).toBeUndefined()
    expect(readResponsesRequest('not json')).toBeUndefined()
    expect(readResponsesRequest(null)).toBeUndefined()
  })
})

describe('readResponsesResponse', () => {
  it('reads text and tool calls, and says the model stopped for a tool', () => {
    const body = {
      status: 'completed',
      output: [
        { type: 'reasoning', id: 'rs_1', summary: [] },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Checking.' }],
        },
        { type: 'function_call', call_id: 'call_1', name: 'forecast', arguments: '{}' },
      ],
    }
    expect(readResponsesResponse(body)).toStrictEqual({
      parts: [
        { kind: 'other', type: 'reasoning' },
        { kind: 'text', text: 'Checking.' },
        { kind: 'tool-call', toolCallId: 'call_1', name: 'forecast', arguments: '{}' },
      ],
      stopReason: 'tool-use',
    })
  })

  it('says when the answer was cut off, finished or refused', () => {
    const text = { type: 'message', content: [{ type: 'output_text', text: 'No' }] }
    expect(
      readResponsesResponse({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [text],
      })?.stopReason,
    ).toBe('max-tokens')
    expect(readResponsesResponse({ status: 'completed', output: [text] })?.stopReason).toBe('end')
    const refusal = { type: 'message', content: [{ type: 'refusal', refusal: 'I will not.' }] }
    expect(readResponsesResponse({ status: 'completed', output: [refusal] })).toStrictEqual({
      parts: [{ kind: 'text', text: 'I will not.' }],
      stopReason: 'refusal',
    })
    expect(readResponsesResponse({ output: [] })).toStrictEqual({ parts: [] })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(readResponsesResponse({ error: { message: 'bad key' } })).toBeUndefined()
    expect(readResponsesResponse('{')).toBeUndefined()
  })
})

describe('readChatCompletionsRequest', () => {
  it('reads the messages in place, tool names and settings', () => {
    const body = {
      model: 'small-model',
      max_completion_tokens: 300,
      temperature: 0,
      stop: 'END',
      tools: [{ type: 'function', function: { name: 'forecast', parameters: {} } }],
      messages: [
        { role: 'system', content: 'You summarize forecasts.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Will it rain in Lisbon?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'forecast', arguments: '{"place":"Lisbon"}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'Sunny.' },
        { role: 'assistant', content: 'No rain.' },
      ],
    }
    expect(readChatCompletionsRequest(body)).toStrictEqual({
      messages: [
        { role: 'system', parts: [{ kind: 'text', text: 'You summarize forecasts.' }] },
        {
          role: 'user',
          parts: [
            { kind: 'text', text: 'Will it rain in Lisbon?' },
            { kind: 'other', type: 'image_url' },
          ],
        },
        {
          role: 'assistant',
          parts: [
            {
              kind: 'tool-call',
              toolCallId: 'call_1',
              name: 'forecast',
              arguments: '{"place":"Lisbon"}',
            },
          ],
        },
        {
          role: 'tool',
          parts: [{ kind: 'tool-result', toolCallId: 'call_1', content: 'Sunny.' }],
        },
        { role: 'assistant', parts: [{ kind: 'text', text: 'No rain.' }] },
      ],
      tools: ['forecast'],
      modelSettings: { maxOutputTokens: 300, temperature: 0, stopSequences: ['END'] },
    })
  })

  it('reads the older max_tokens and a list of stops', () => {
    expect(
      readChatCompletionsRequest({ messages: [], max_tokens: 50, stop: ['A', 'B'] }),
    ).toStrictEqual({
      messages: [],
      modelSettings: { maxOutputTokens: 50, stopSequences: ['A', 'B'] },
    })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(readChatCompletionsRequest({ input: 'another API' })).toBeUndefined()
    expect(readChatCompletionsRequest(7)).toBeUndefined()
  })
})

/** What a response with one choice, ended this way, reads as. */
function answer(finish: string, message: Record<string, unknown>) {
  return readChatCompletionsResponse({ choices: [{ finish_reason: finish, message }] })
}

describe('readChatCompletionsResponse', () => {
  it('reads the first choice and its stop reason', () => {
    const body = {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: 'Checking.',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'forecast', arguments: '{}' } },
            ],
          },
        },
      ],
    }
    expect(readChatCompletionsResponse(JSON.stringify(body))).toStrictEqual({
      parts: [
        { kind: 'text', text: 'Checking.' },
        { kind: 'tool-call', toolCallId: 'call_1', name: 'forecast', arguments: '{}' },
      ],
      stopReason: 'tool-use',
    })
  })

  it('says when the answer was finished, cut off or refused', () => {
    expect(answer('stop', { content: 'No rain.' })).toStrictEqual({
      parts: [{ kind: 'text', text: 'No rain.' }],
      stopReason: 'end',
    })
    expect(answer('length', { content: 'No' })?.stopReason).toBe('max-tokens')
    expect(answer('stop', { content: null, refusal: 'I will not.' })).toStrictEqual({
      parts: [{ kind: 'text', text: 'I will not.' }],
      stopReason: 'refusal',
    })
  })

  it('answers undefined for a body it cannot read', () => {
    expect(readChatCompletionsResponse({ choices: [] })).toBeUndefined()
    expect(readChatCompletionsResponse({ error: { message: 'bad key' } })).toBeUndefined()
    expect(readChatCompletionsResponse('nope')).toBeUndefined()
  })
})
