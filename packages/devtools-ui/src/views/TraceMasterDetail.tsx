import type { RunTrace, TraceEntry } from '@rharvey/whorl-devtools'
import { createSignal, For, Show } from 'solid-js'
import { JsonView } from '../components/JsonView.jsx'
import { Notice } from '../components/Notice.jsx'
import { formatMs, formatTimestamp } from '../format.js'

function EntryDetail(props: { readonly entry: TraceEntry }) {
  return (
    <div class="entry-detail">
      <div class="detail-head">
        <span class="micro-label">{props.entry.type}</span>
        <Show when={props.entry.name !== undefined}>
          <span class="mono">{props.entry.name}</span>
        </Show>
      </div>
      <table class="kv-table">
        <tbody>
          <tr>
            <th>Seq</th>
            <td class="mono">{props.entry.seq}</td>
          </tr>
          <tr>
            <th>Time</th>
            <td class="mono">{formatTimestamp(props.entry.ts)}</td>
          </tr>
          <Show when={props.entry.stepIndex !== undefined}>
            <tr>
              <th>Step</th>
              <td class="mono">{props.entry.stepIndex}</td>
            </tr>
          </Show>
          <Show when={props.entry.toolCallId !== undefined}>
            <tr>
              <th>Tool call</th>
              <td class="mono">{props.entry.toolCallId}</td>
            </tr>
          </Show>
          <Show when={props.entry.durationMs !== undefined}>
            <tr>
              <th>Duration</th>
              <td class="mono">{formatMs(props.entry.durationMs)}</td>
            </tr>
          </Show>
        </tbody>
      </table>
      <JsonView value={props.entry.payload} />
    </div>
  )
}

export function TraceMasterDetail(props: { readonly trace: RunTrace }) {
  const [selectedSeq, setSelectedSeq] = createSignal(props.trace.entries[0]?.seq)
  const selected = () => props.trace.entries.find((entry) => entry.seq === selectedSeq())

  return (
    <Show
      when={props.trace.entries.length > 0}
      fallback={<Notice>No trace entries for this run.</Notice>}
    >
      <div class="master-detail">
        <div class="master-list">
          <table class="data-table selectable">
            <thead>
              <tr>
                <th>seq</th>
                <th>type</th>
                <th>step</th>
                <th>name</th>
                <th>duration</th>
              </tr>
            </thead>
            <tbody>
              <For each={props.trace.entries}>
                {(entry) => (
                  <tr
                    classList={{ selected: entry.seq === selectedSeq() }}
                    onClick={() => setSelectedSeq(entry.seq)}
                  >
                    <td class="mono">{entry.seq}</td>
                    <td class="mono">{entry.type}</td>
                    <td class="mono">{entry.stepIndex ?? '—'}</td>
                    <td class="mono">{entry.name ?? '—'}</td>
                    <td class="mono">{formatMs(entry.durationMs)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
        <div class="detail-pane">
          <Show when={selected()} keyed fallback={<Notice>Select a trace entry.</Notice>}>
            {(entry) => <EntryDetail entry={entry} />}
          </Show>
        </div>
      </div>
    </Show>
  )
}
