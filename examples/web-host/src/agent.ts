/**
 * The agent this server runs, and the model behind it.
 *
 * The agent keeps notes for whoever is signed in. Its one tool reads the
 * tenant from the context the host hands every tool call, so one tenant's
 * notes never reach another's, whatever the model asks for.
 *
 * With `ANTHROPIC_API_KEY` set, the agent talks to Claude. Without it, a
 * scripted model answers, so the example runs with no key and no cost.
 */

import { defineAgent, tool, type ModelProvider } from '@rrharvey/whorl'
import { anthropicProvider } from '@rrharvey/whorl-anthropic'
import { scriptedModel } from '@rrharvey/whorl/testing'

/**
 * REPLACE: a real deployment keeps notes in its own database. This map lives
 * in memory and is gone when the process stops.
 */
const notesByTenant = new Map<string, string[]>()

const saveNote = tool({
  name: 'save_note',
  description: 'Saves a short note for the signed-in user.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', description: 'The note to keep.' } },
    required: ['text'],
  },
  effectful: true,
  // Saving twice after a crash would keep the note twice.
  honorsIdempotencyKey: false,
  run: (args, context) => {
    const text = typeof args['text'] === 'string' ? args['text'] : ''
    const notes = notesByTenant.get(context.scope.tenantId) ?? []
    notes.push(text)
    notesByTenant.set(context.scope.tenantId, notes)
    return `Saved. You have ${notes.length} note${notes.length === 1 ? '' : 's'}.`
  },
})

/** The agent's definition. Every host that runs it gets the same prompt and tools. */
export const agent = defineAgent({
  name: 'notes',
  model: process.env['ANTHROPIC_API_KEY'] === undefined ? 'scripted-1' : 'claude-sonnet-5',
  systemPrompt: 'You keep short notes for the user. Save anything they ask you to remember.',
  systemPromptVersion: 'notes@1',
  tools: [saveNote],
})

/**
 * A model with no key behind it, for running the example without cost and for
 * its tests. It saves the user's message as a note, then
 * repeats what the tool answered, so every turn shows a tool call.
 */
export const scripted = scriptedModel((request) => {
  const last = request.messages.at(-1)
  if (last?.role === 'tool') return { text: last.text }
  return {
    text: 'Saving that.',
    calls: [{ name: 'save_note', arguments: { text: (last?.text ?? '').trim() } }],
  }
})

/** Claude when a key is set, the scripted model when not. */
export function provider(): ModelProvider {
  const apiKey = process.env['ANTHROPIC_API_KEY']
  return apiKey === undefined || apiKey === '' ? scripted : anthropicProvider({ apiKey })
}
