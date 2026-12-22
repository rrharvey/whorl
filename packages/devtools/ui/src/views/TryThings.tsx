import type { ReplayResult, RunTaint } from '../../../dist/index.js'
import { createSignal, For, Show } from 'solid-js'
import type { ReplayRequest, Scope } from '../api.js'
import { isNotConfigured, postCompare, postReplay } from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'

type ActionState<T> =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running' }
  | { readonly phase: 'done'; readonly value: T }
  | { readonly phase: 'error'; readonly message: string }

function doneValue<T>(state: ActionState<T>): T | undefined {
  return state.phase === 'done' ? state.value : undefined
}

function errorText<T>(state: ActionState<T>): string | undefined {
  return state.phase === 'error' ? state.message : undefined
}

function TaintTable(props: { readonly taint: RunTaint }) {
  return (
    <div class="taint-result">
      <p>
        <Badge kind={props.taint.tainted ? 'error' : 'ok'}>
          {props.taint.tainted ? 'tainted' : 'clean'}
        </Badge>
        <Show when={props.taint.firstTaintedStep !== undefined}>
          <span class="dim"> first divergence at step {props.taint.firstTaintedStep}</span>
        </Show>
      </p>
      <table class="data-table">
        <thead>
          <tr>
            <th>step</th>
            <th>status</th>
            <th>causes</th>
          </tr>
        </thead>
        <tbody>
          <For each={props.taint.steps}>
            {(step) => (
              <tr>
                <td class="mono">{step.stepIndex}</td>
                <td>
                  <Badge kind={step.tainted ? 'error' : 'ok'}>
                    {step.tainted ? 'tainted' : 'clean'}
                  </Badge>
                </td>
                <td>{step.causes.join(', ')}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  )
}

function CompareSection(props: { readonly replay: ReplayResult }) {
  const [state, setState] = createSignal<ActionState<RunTaint>>({ phase: 'idle' })
  const compare = () => {
    setState({ phase: 'running' })
    void (async () => {
      try {
        const taint = await postCompare({
          replay: {
            tenantId: props.replay.replay.scope.tenantId,
            conversationId: props.replay.replay.scope.conversationId,
            runId: props.replay.replay.runId,
          },
          source: {
            tenantId: props.replay.source.scope.tenantId,
            conversationId: props.replay.source.scope.conversationId,
            runId: props.replay.source.runId,
          },
        })
        setState({ phase: 'done', value: taint })
      } catch (error) {
        setState({ phase: 'error', message: errorMessage(error) })
      }
    })()
  }
  return (
    <div class="compare-section">
      <p>
        Replayed into <span class="mono">{props.replay.replay.scope.conversationId}</span> as run{' '}
        <span class="mono">{props.replay.replay.runId}</span> ({props.replay.seededMessages} seeded
        messages).
      </p>
      <button type="button" onClick={compare} disabled={state().phase === 'running'}>
        {state().phase === 'running' ? 'Comparing…' : 'Compare to source'}
      </button>
      <Show when={errorText(state())} keyed>
        {(message) => <Notice>{message}</Notice>}
      </Show>
      <Show when={doneValue(state())} keyed>
        {(taint) => <TaintTable taint={taint} />}
      </Show>
    </div>
  )
}

export function TryThings(props: { readonly scope: Scope; readonly runId: string }) {
  const [promptText, setPromptText] = createSignal('')
  const [promptVersion, setPromptVersion] = createSignal('')
  const [into, setInto] = createSignal(`replay-${crypto.randomUUID().slice(0, 8)}`)
  const [principal, setPrincipal] = createSignal('devtools-ui')
  const [state, setState] = createSignal<ActionState<ReplayResult>>({ phase: 'idle' })

  const replay = () => {
    setState({ phase: 'running' })
    void (async () => {
      try {
        const text = promptText().trim()
        const version = promptVersion().trim()
        const request: ReplayRequest = {
          source: {
            tenantId: props.scope.tenant ?? '',
            conversationId: props.scope.conversationId,
            runId: props.runId,
          },
          into: { conversationId: into().trim() },
          principal: principal().trim(),
          ...(text.length > 0
            ? { prompt: { text, ...(version.length > 0 ? { version } : {}) } }
            : {}),
        }
        const result = await postReplay(request)
        setState({ phase: 'done', value: result })
      } catch (error) {
        setState({
          phase: 'error',
          message: isNotConfigured(error)
            ? 'Replay unavailable — no host configured on this server.'
            : errorMessage(error),
        })
      }
    })()
  }

  return (
    <div class="try-things">
      <p class="dim">Edit the system prompt and replay this run against it.</p>
      <label>
        <span class="micro-label">System prompt</span>
        <textarea
          rows={6}
          placeholder="system prompt text (leave blank to replay unchanged)"
          value={promptText()}
          onInput={(event) => setPromptText(event.currentTarget.value)}
        />
      </label>
      <label>
        <span class="micro-label">Prompt version</span>
        <input
          type="text"
          placeholder="prompt version (leave blank to label it from the text)"
          value={promptVersion()}
          onInput={(event) => setPromptVersion(event.currentTarget.value)}
        />
      </label>
      <label>
        <span class="micro-label">Into conversation</span>
        <input type="text" value={into()} onInput={(event) => setInto(event.currentTarget.value)} />
      </label>
      <label>
        <span class="micro-label">Principal</span>
        <input
          type="text"
          placeholder="principal"
          value={principal()}
          onInput={(event) => setPrincipal(event.currentTarget.value)}
        />
      </label>
      <div>
        <button type="button" onClick={replay} disabled={state().phase === 'running'}>
          {state().phase === 'running' ? 'Replaying…' : 'Replay'}
        </button>
      </div>
      <Show when={errorText(state())} keyed>
        {(message) => <Notice>{message}</Notice>}
      </Show>
      <Show when={doneValue(state())} keyed>
        {(result) => <CompareSection replay={result} />}
      </Show>
    </div>
  )
}
