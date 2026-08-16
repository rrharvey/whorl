import { For } from 'solid-js'

export interface TabDef<Id extends string = string> {
  readonly id: Id
  readonly label: string
}

/**
 * A flat tab strip. Adding a view to a page is one entry in its `tabs`
 * array plus a branch in the page's content switch — the strip itself
 * never changes shape.
 */
export function Tabs<Id extends string>(props: {
  readonly tabs: readonly TabDef<Id>[]
  readonly active: Id
  readonly onSelect: (id: Id) => void
}) {
  return (
    <div class="tabs" role="tablist">
      <For each={props.tabs}>
        {(tab) => (
          <button
            type="button"
            role="tab"
            class="tab"
            classList={{ active: props.active === tab.id }}
            aria-selected={props.active === tab.id}
            onClick={() => props.onSelect(tab.id)}
          >
            {tab.label}
          </button>
        )}
      </For>
    </div>
  )
}
