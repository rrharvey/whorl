/**
 * A model that answers from a script, so the example runs with no API key.
 *
 * When the newest block is the user's question, it asks the weather tool about
 * the place named in it. When the newest block is the tool's answer, it repeats
 * that answer as its reply. Every turn therefore takes two steps and makes one
 * tool call, which is all the example needs to show.
 */

import { SCRIPTED_PROVIDER_ID, scriptedModel } from '@rrharvey/whorl-run/testing'

export const PROVIDER_ID = SCRIPTED_PROVIDER_ID
export const MODEL = 'scripted-1'

export const { renderer, adapter } = scriptedModel((request) => {
  const last = request.messages.at(-1)
  if (last?.role === 'tool') return { text: last.text }
  const place = (last?.text ?? '').trim() || 'Lisbon'
  return {
    text: `Checking the weather in ${place}.`,
    calls: [{ name: 'weather', arguments: { place } }],
  }
})
