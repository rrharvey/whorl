/** Prints a run's lines the way a terminal wants them: a clock time in front, and color when it can show it. */

import { styleText } from 'node:util'
import type { RunLogLine } from './run-log.js'

const STYLES = { info: undefined, warn: 'yellow', error: 'red' } as const

export interface TerminalLogOptions {
  /** Only what went wrong. */
  readonly quiet?: boolean
  readonly out?: NodeJS.WritableStream
}

export function terminalLog(options: TerminalLogOptions = {}): (line: RunLogLine) => void {
  const out = options.out ?? process.stdout
  return ({ at, level, text }) => {
    if (options.quiet === true && level === 'info') return
    const style = STYLES[level]
    // Given the stream, `styleText` leaves color out for a pipe or `NO_COLOR`.
    const said = style === undefined ? text : styleText(style, text, { stream: out })
    out.write(`${styleText('dim', clock(at), { stream: out })}  ${said}\n`)
  }
}

function clock(at: number): string {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}
