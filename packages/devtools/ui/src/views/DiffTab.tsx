/**
 * What changed between a model call's request and the one before it.
 *
 * The request before is the previous step of the same run. A run's first step
 * is compared with the last step of the run before it on the path, because
 * that is the request a provider's cache would still hold.
 *
 * The first changed byte comes first. A provider's cache reads a request from
 * the front and stops at the first difference, so that one number says how
 * much of this request the cache could have served.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { StepRequest } from '../../../dist/advanced.js'
import { createMemo, For, Match, Show, Switch } from 'solid-js'
import { errorMessage } from '../components/Notice.jsx'
import { fieldWords } from '../field-words.js'
import { formatExactBytes, formatInt, formatShare } from '../format.js'
import { blockText, diffRequests, type BlockChange, type RebuiltRequest } from '../request-diff.js'
import { Callout, CliFoot, Exact } from './pieces.jsx'
import { blockName } from './RequestTab.jsx'
import { Fact } from './RunSections.jsx'

/** Which step a request belongs to, for the labels and the commands. */
export interface StepRef {
  readonly runId: string
  readonly stepIndex: number
  /** What to call it in a sentence, such as "the model call before it". */
  readonly label: string
}

function rebuiltOf(request: StepRequest | undefined): RebuiltRequest | undefined {
  return request !== undefined && 'body' in request ? request : undefined
}

/** Why a request has no rebuild to compare, in a sentence. */
function whyNot(request: StepRequest | undefined, error: unknown): string {
  if (error !== undefined) return errorMessage(error)
  if (request !== undefined && 'reason' in request) return request.reason
  return 'nothing was rebuilt'
}

const MARKS: Readonly<Record<BlockChange['status'], string>> = {
  same: '=',
  added: '+',
  removed: '−',
  changed: '~',
}

function Change(props: { readonly change: BlockChange; readonly index: number }) {
  const block = () => props.change.after ?? props.change.before
  return (
    <article class={`dblk dblk-${props.change.status}`}>
      <header class="blk-head">
        <span class="dblk-mark mono" aria-hidden="true">
          {MARKS[props.change.status]}
        </span>
        <span class="dblk-status">{props.change.status}</span>
        <Show when={block()} keyed>
          {(found) => (
            <>
              <span class="blk-name" title={`region ${found.region}, role ${found.role}`}>
                {blockName(found)}
              </span>
              <Show when={found.nodeId}>
                <span class="mono dim">{found.nodeId}</span>
              </Show>
              <span class="blk-size mono">
                <Show
                  when={props.change.status === 'changed'}
                  fallback={formatExactBytes(found.bytes)}
                >
                  {formatExactBytes(props.change.before?.bytes ?? 0)} →{' '}
                  {formatExactBytes(props.change.after?.bytes ?? 0)}
                </Show>
              </span>
            </>
          )}
        </Show>
      </header>
      <Switch>
        <Match when={props.change.status === 'changed'}>
          <Show when={props.change.wholeText}>
            <p class="rail-hint">
              Too long to compare line by line, so every line of the earlier text shows as removed
              and every line of the later one as added.
            </p>
          </Show>
          <pre class="exact mono dlines">
            <For each={props.change.lines}>
              {(line) => (
                <span class={`dline dline-${line.kind}`}>
                  {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
                  {line.text}
                  {'\n'}
                </span>
              )}
            </For>
          </pre>
        </Match>
        <Match when={props.change.status === 'added' || props.change.status === 'removed'}>
          <Show when={block()} keyed>
            {(found) => <Exact text={blockText(found)} />}
          </Show>
        </Match>
      </Switch>
    </article>
  )
}

export function DiffTab(props: {
  readonly conversationId: string
  readonly current: StepRef
  /** The step this one is compared with. Undefined on the first model call of the path. */
  readonly previous: StepRef | undefined
  readonly request: StepRequest | undefined
  readonly requestLoading: boolean
  readonly requestError: unknown
  readonly previousRequest: StepRequest | undefined
  readonly previousLoading: boolean
  readonly previousError: unknown
  /** What this call read from the provider's cache, to set beside the shared prefix. */
  readonly cacheReadTokens: number | undefined
}) {
  const now = createMemo(() => rebuiltOf(props.request))
  const was = createMemo(() => rebuiltOf(props.previousRequest))
  const diff = createMemo(() => {
    const before = was()
    const after = now()
    return before === undefined || after === undefined ? undefined : diffRequests(before, after)
  })
  return (
    <div class="tab-body">
      <Switch>
        <Match when={props.previous === undefined}>
          <p class="rail-hint">
            This is the first model call on this path, so there is no request before it to compare
            with.
          </p>
        </Match>
        <Match when={props.requestLoading || props.previousLoading}>
          <p class="rail-hint">Rebuilding both requests…</p>
        </Match>
        <Match when={now() === undefined}>
          <Callout kind="warn">
            This request could not be rebuilt, so there is nothing to compare:{' '}
            {whyNot(props.request, props.requestError)}.
          </Callout>
        </Match>
        <Match when={was() === undefined}>
          <Callout kind="warn">
            The request of {props.previous?.label} could not be rebuilt, so there is nothing to
            compare with: {whyNot(props.previousRequest, props.previousError)}.
          </Callout>
        </Match>
        <Match when={diff()} keyed>
          {(found) => (
            <>
              <Show
                when={
                  props.request?.status === 'mismatch' ||
                  props.previousRequest?.status === 'mismatch'
                }
              >
                <Callout kind="bad">
                  One of the two rebuilds does not have its recorded hash, so this compares
                  rebuilds, and one of them is not what was sent.
                </Callout>
              </Show>
              <Show
                when={!found.identical}
                fallback={
                  <Callout kind="note">The two request bodies are byte for byte the same.</Callout>
                }
              >
                <div class="strip">
                  <div
                    class="strip-cell"
                    title="The offset of the first byte of this request's body that differs from the request before. A provider's cache can serve nothing past it."
                  >
                    <span class="strip-value mono">{formatInt(found.sharedPrefixBytes)}</span>
                    <span class="strip-label mono">first changed byte</span>
                  </div>
                  <div
                    class="strip-cell"
                    title="The share of this request's body in front of the first changed byte."
                  >
                    <span class="strip-value mono">
                      {formatShare(found.sharedPrefixBytes, found.afterBytes)}
                    </span>
                    <span class="strip-label mono">shared prefix</span>
                  </div>
                  <div class="strip-cell">
                    <span class="strip-value mono">{formatInt(found.beforeBytes)}</span>
                    <span class="strip-label mono">bytes before</span>
                  </div>
                  <div class="strip-cell">
                    <span class="strip-value mono">{formatInt(found.afterBytes)}</span>
                    <span class="strip-label mono">bytes now</span>
                  </div>
                  <Show when={props.cacheReadTokens !== undefined}>
                    <div
                      class="strip-cell"
                      title="Tokens of this call the cache covered. Recorded as cacheReadTokens."
                    >
                      <span class="strip-value mono">{formatInt(props.cacheReadTokens ?? 0)}</span>
                      <span class="strip-label mono">{fieldWords('cacheReadTokens')}</span>
                    </div>
                  </Show>
                </div>
              </Show>
              <Show when={found.settingsChanged.length > 0}>
                <Fact
                  label="settings changed"
                  hint="Recorded settings whose values differ between the two requests."
                >
                  {found.settingsChanged.map(fieldWords).join(', ')}
                </Fact>
              </Show>
              <Show when={found.toolsChanged}>
                <Fact label="tools" hint="The two requests offered different tools.">
                  changed
                </Fact>
              </Show>
              <For each={found.blocks}>
                {(change, at) => <Change change={change} index={at()} />}
              </For>
            </>
          )}
        </Match>
      </Switch>
      <Show when={props.previous} keyed>
        {(previous) => (
          <CliFoot
            command={`whorl runs request ${previous.runId} --step ${previous.stepIndex} --conversation ${props.conversationId}`}
          />
        )}
      </Show>
      <CliFoot
        command={`whorl runs request ${props.current.runId} --step ${props.current.stepIndex} --conversation ${props.conversationId}`}
      />
    </div>
  )
}
