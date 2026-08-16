import type { ReaderLagEntry } from '../api.js'
import { fetchHealth, type Scope } from '../api.js'
import { el, mount } from '../dom.js'

function streamLabel(stream: ReaderLagEntry['stream']): string {
  return stream.scope === 'run' ? `run ${stream.runId}` : `conversation ${stream.conversationId}`
}

export async function renderHealth(root: Element, scope: Scope): Promise<void> {
  mount(root, el('h1', {}, `Health: ${scope.conversationId}`))
  const report = await fetchHealth(scope)

  root.append(
    el('h2', {}, 'Reader lag'),
    report.readerLag.length === 0
      ? el('p', {}, 'No readers.')
      : el(
          'table',
          {},
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', {}, 'reader'),
              el('th', {}, 'stream'),
              el('th', {}, 'checkpoint'),
              el('th', {}, 'tail'),
              el('th', {}, 'lag'),
            ),
          ),
          el(
            'tbody',
            {},
            ...report.readerLag.map((lag) =>
              el(
                'tr',
                {},
                el('td', {}, lag.reader),
                el('td', {}, streamLabel(lag.stream)),
                el('td', {}, String(lag.checkpointSeq)),
                el('td', {}, String(lag.tailSeq)),
                el('td', {}, String(lag.lag)),
              ),
            ),
          ),
        ),
  )

  root.append(
    el('h2', {}, 'Stalled runs'),
    report.stalledRuns.length === 0
      ? el('p', {}, 'None.')
      : el(
          'ul',
          {},
          ...report.stalledRuns.map((run) =>
            el('li', {}, `${streamLabel(run.stream)}: last ${run.lastType}, ${run.ageMs}ms ago`),
          ),
        ),
  )

  root.append(
    el('h2', {}, 'Expired suspensions'),
    report.expiredSuspensions.length === 0
      ? el('p', {}, 'None.')
      : el(
          'ul',
          {},
          ...report.expiredSuspensions.map((wait) =>
            el(
              'li',
              {},
              `${wait.runId} step ${wait.stepIndex} (${wait.name}): waited ${wait.waitedMs}ms of ${wait.timeoutMs}ms`,
            ),
          ),
        ),
  )

  const faults = report.faults?.filter((record) => record.kind === 'fault')
  root.append(
    el('h2', {}, 'Faults'),
    faults === undefined
      ? el('p', {}, 'Not configured — no diagnostics file given to this server.')
      : faults.length === 0
        ? el('p', {}, 'No faults.')
        : el(
            'ul',
            {},
            ...faults.map((fault) =>
              el('li', {}, `${fault.severity} at ${String(fault.at)}: ${fault.detail.kind}`),
            ),
          ),
  )
}
