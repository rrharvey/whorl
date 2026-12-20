/**
 * How to read one way forward from a split: the line under each choice in the
 * stream, and the same facts spelled out for the rail.
 *
 * Every number here counts the whole of what was recorded down that side,
 * whether or not it is the side being followed.
 */

import { formatGap } from './event-detail.js'
import type { BranchOption } from './stream.js'

/** The line under each way forward: how big it is, and anything that went wrong. */
export function optionStats(option: BranchOption, forkedAt: number | undefined): string {
  const parts = [count(option.messages, 'message'), count(option.runs, 'run')]
  if (option.troubled > 0) parts.push(`${option.troubled} did not finish`)
  if (option.interrupted) parts.push('a message was cut off')
  const waited = startedAfter(option, forkedAt)
  if (waited !== undefined) parts.push(waited)
  return parts.join(' · ')
}

/** The same facts one to a line, for the rail. */
export function branchFacts(
  option: BranchOption,
  forkedAt: number | undefined,
): readonly { readonly label: string; readonly value: string }[] {
  const facts = [
    { label: 'why it exists', value: option.reason ?? 'the original line' },
    { label: 'messages', value: count(option.messages, 'message') },
    {
      label: 'runs',
      value:
        option.troubled === 0
          ? count(option.runs, 'run')
          : `${count(option.runs, 'run')} · ${option.troubled} did not finish`,
    },
  ]
  if (option.interrupted)
    facts.push({ label: 'cut off', value: 'a message was cut off mid-answer' })
  const waited = startedAfter(option, forkedAt)
  if (waited !== undefined) facts.push({ label: 'started', value: `${waited} than the split` })
  facts.push({
    label: 'the last word',
    value: option.live ? 'stands down this way' : 'stands on another way',
  })
  return facts
}

function count(many: number, thing: string): string {
  return `${many} ${many === 1 ? thing : `${thing}s`}`
}

/** How long after the split this side began, when the record says. */
function startedAfter(option: BranchOption, forkedAt: number | undefined): string | undefined {
  if (forkedAt === undefined || option.startedAt === undefined) return undefined
  if (option.startedAt <= forkedAt) return undefined
  return formatGap(option.startedAt - forkedAt)
}
