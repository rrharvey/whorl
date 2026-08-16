import type { RunTaint, StepVerification } from '@rharvey/whorl-devtools'
import {
  fetchRunCost,
  fetchRunScore,
  fetchRunTrace,
  fetchRunVerify,
  isNotConfigured,
  postCompare,
  postReplay,
  type Scope,
} from '../api.js'
import { el, mount } from '../dom.js'
import { formatMs, formatTimestamp } from '../format.js'
import { renderCostTable } from './cost.js'

function badgeFor(step: StepVerification): HTMLElement {
  const badge = el('span', { class: `badge badge-${step.status}` }, step.status)
  const detail =
    step.status === 'match'
      ? `${step.bytes} bytes, ${step.how}`
      : step.status === 'mismatch'
        ? `recorded ${step.recordedHash} vs rebuilt ${step.rebuiltHash}`
        : step.status === 'unavailable'
          ? step.reason
          : `recorded v${step.recorded} vs this build's v${step.rebuilds}`
  return el('div', {}, badge, el('span', {}, ` step ${step.stepIndex}: ${detail}`))
}

async function renderContextInspector(root: Element, scope: Scope, runId: string): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Context inspector'))
  root.append(section)
  try {
    const report = await fetchRunVerify(scope, runId)
    section.append(
      el('p', {}, `Status: ${report.status}`),
      ...report.steps.map((step: StepVerification) => badgeFor(step)),
    )
  } catch (error) {
    section.append(
      el(
        'p',
        { class: 'notice' },
        isNotConfigured(error)
          ? 'Verification unavailable — no renderer configured on this server.'
          : `Verification failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    )
  }
}

async function renderTrace(root: Element, scope: Scope, runId: string): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Trace'))
  root.append(section)
  const trace = await fetchRunTrace(scope, runId)
  section.append(
    el(
      'p',
      {},
      `${trace.outcome} · ${trace.stepCount} steps · ${trace.modelCalls} model calls · ${trace.toolCalls} tool calls · ${formatMs(trace.totalMs)} total`,
    ),
  )
  const rows = trace.entries.map((entry) => {
    const payload = el('pre', {}, JSON.stringify(entry.payload, undefined, 2))
    payload.hidden = true
    const toggle = el('button', { type: 'button' }, 'payload')
    toggle.addEventListener('click', () => {
      payload.hidden = !payload.hidden
    })
    return el(
      'tr',
      {},
      el('td', {}, String(entry.seq)),
      el('td', {}, formatTimestamp(entry.ts)),
      el('td', {}, entry.type),
      el('td', {}, entry.stepIndex === undefined ? '—' : String(entry.stepIndex)),
      el('td', {}, entry.name ?? '—'),
      el('td', {}, formatMs(entry.durationMs)),
      el('td', {}, toggle, payload),
    )
  })
  section.append(
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'seq'),
          el('th', {}, 'ts'),
          el('th', {}, 'type'),
          el('th', {}, 'step'),
          el('th', {}, 'name'),
          el('th', {}, 'duration'),
          el('th', {}, 'payload'),
        ),
      ),
      el('tbody', {}, ...rows),
    ),
  )
}

async function renderRunCost(root: Element, scope: Scope, runId: string): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Cost'))
  root.append(section)
  const report = await fetchRunCost(scope, runId)
  section.append(renderCostTable(report))
}

async function renderScores(root: Element, scope: Scope, runId: string): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Scores'))
  root.append(section)
  const { scores } = await fetchRunScore(scope, runId)
  if (scores.length === 0) {
    section.append(el('p', {}, 'No score rows for this run.'))
    return
  }
  const rows = scores.map((score) =>
    el(
      'tr',
      {},
      el('td', {}, score.scorerId),
      el('td', {}, score.outcome.state),
      el(
        'td',
        {},
        score.outcome.state === 'scored' ? String(score.outcome.value) : score.outcome.message,
      ),
      el('td', {}, formatTimestamp(score.ts)),
    ),
  )
  section.append(
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'scorer'),
          el('th', {}, 'state'),
          el('th', {}, 'value'),
          el('th', {}, 'ts'),
        ),
      ),
      el('tbody', {}, ...rows),
    ),
  )
}

function taintTable(taint: RunTaint): HTMLElement {
  const rows = taint.steps.map((step) =>
    el(
      'tr',
      {},
      el('td', {}, String(step.stepIndex)),
      el('td', {}, step.tainted ? 'tainted' : 'clean'),
      el('td', {}, step.causes.join(', ')),
    ),
  )
  return el(
    'div',
    {},
    el(
      'p',
      {},
      `${taint.tainted ? 'Tainted' : 'Clean'}${
        taint.firstTaintedStep === undefined
          ? ''
          : ` — first divergence at step ${taint.firstTaintedStep}`
      }`,
    ),
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el('tr', {}, el('th', {}, 'step'), el('th', {}, 'status'), el('th', {}, 'causes')),
      ),
      el('tbody', {}, ...rows),
    ),
  )
}

function renderTryThings(root: Element, scope: Scope, runId: string): void {
  const result = el('div', {})
  const section = el(
    'section',
    {},
    el('h2', {}, 'Try things'),
    el('p', {}, 'Edit the system prompt and replay this run against it.'),
  )
  const promptText = el('textarea', {
    rows: '6',
    placeholder: 'system prompt text (leave blank to replay unchanged)',
  })
  const promptVersion = el('input', {
    type: 'text',
    placeholder: 'prompt version (required if editing)',
  })
  const into = el('input', { type: 'text', value: `replay-${crypto.randomUUID().slice(0, 8)}` })
  const principal = el('input', { type: 'text', value: 'devtools-ui', placeholder: 'principal' })
  const runButton = el('button', { type: 'button' }, 'Replay')

  runButton.addEventListener('click', () => {
    void (async () => {
      mount(result, el('p', {}, 'Replaying…'))
      try {
        const text = promptText.value.trim()
        const version = promptVersion.value.trim()
        const request = {
          source: {
            tenantId: scope.tenant ?? '',
            conversationId: scope.conversationId,
            runId,
          },
          into: { conversationId: into.value.trim() },
          principal: principal.value.trim(),
          ...(text.length > 0 && version.length > 0 ? { prompt: { text, version } } : {}),
        }
        const replay = await postReplay(request)
        const compareButton = el('button', { type: 'button' }, 'Compare to source')
        const compareOutput = el('div', {})
        compareButton.addEventListener('click', () => {
          void (async () => {
            mount(compareOutput, el('p', {}, 'Comparing…'))
            try {
              const taint = await postCompare({
                replay: {
                  tenantId: replay.replay.scope.tenantId,
                  conversationId: replay.replay.scope.conversationId,
                  runId: replay.replay.runId,
                },
                source: {
                  tenantId: replay.source.scope.tenantId,
                  conversationId: replay.source.scope.conversationId,
                  runId: replay.source.runId,
                },
              })
              mount(compareOutput, taintTable(taint))
            } catch (error) {
              mount(
                compareOutput,
                el(
                  'p',
                  { class: 'notice' },
                  error instanceof Error ? error.message : String(error),
                ),
              )
            }
          })()
        })
        mount(
          result,
          el(
            'p',
            {},
            `Replayed into ${replay.replay.scope.conversationId} as run ${replay.replay.runId} (${replay.seededMessages} seeded messages).`,
          ),
          compareButton,
          compareOutput,
        )
      } catch (error) {
        mount(
          result,
          el(
            'p',
            { class: 'notice' },
            isNotConfigured(error)
              ? 'Replay unavailable — no host configured on this server.'
              : error instanceof Error
                ? error.message
                : String(error),
          ),
        )
      }
    })()
  })

  section.append(
    el('label', {}, 'System prompt', promptText),
    el('label', {}, 'Prompt version', promptVersion),
    el('label', {}, 'Into conversation', into),
    el('label', {}, 'Principal', principal),
    runButton,
    result,
  )
  root.append(section)
}

export async function renderRun(root: Element, scope: Scope, runId: string): Promise<void> {
  mount(root, el('h1', {}, `Run ${runId}`))
  await renderContextInspector(root, scope, runId)
  await renderTrace(root, scope, runId)
  await renderRunCost(root, scope, runId)
  await renderScores(root, scope, runId)
  renderTryThings(root, scope, runId)
}
