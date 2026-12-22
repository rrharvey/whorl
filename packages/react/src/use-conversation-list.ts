'use client'

// The line above marks this module as browser code for frameworks that render
// components on the server, such as Next.js. It has to come first in the file.

import { useMemo, useSyncExternalStore } from 'react'
import {
  listConversations,
  type ConversationListItem,
  type ListConversationsOptions,
  type RequestHeaders,
} from '@rharvey/whorl/browser'
import { useLatestHeaders } from './use-latest-headers.js'

/**
 * Settings for {@link useConversationList}: where the host is, and which
 * conversations to list.
 *
 * @stable
 */
export type ConversationListOptions = Omit<ListConversationsOptions, 'cursor' | 'signal'>

/**
 * What {@link useConversationList} returns: the rows loaded so far, and the
 * functions that load more. Both functions keep the same identity while the
 * options stay the same. Neither rejects. A failure is in `error`.
 *
 * @stable
 */
export interface ConversationList {
  /** The rows loaded so far, most recently active first. Each conversation appears once. */
  readonly conversations: readonly ConversationListItem[]
  /** Whether a request is on its way. The rows already loaded stay in place meanwhile. */
  readonly loading: boolean
  /** Whether the host has more rows for `loadMore` to fetch. */
  readonly hasMore: boolean
  /** Why the last request failed. Cleared when the next one starts. */
  readonly error: Error | undefined
  /**
   * Adds the next page to the end. Does nothing while a request is on its way,
   * or when there are no more rows.
   */
  readonly loadMore: () => Promise<void>
  /**
   * Loads the list again from the top, as many rows as it shows now. New and
   * changed conversations move up, and deleted ones go.
   */
  readonly refresh: () => Promise<void>
}

type ListState = Omit<ConversationList, 'loadMore' | 'refresh'>

/** Before the first page arrives, on the server and in the first browser render. */
const INITIAL_STATE: ListState = {
  conversations: [],
  loading: true,
  hasMore: false,
  error: undefined,
}

interface ListStore {
  /** Loads the list, and returns the function that stops any request on its way. */
  readonly subscribe: (onChange: () => void) => () => void
  readonly getState: () => ListState
  readonly loadMore: () => Promise<void>
  readonly refresh: () => Promise<void>
}

/**
 * Adds a page's rows, skipping a conversation already listed. One that takes a
 * message between two requests moves to the front and pushes another row onto
 * the next page, so two pages can hold the same row.
 */
function withPage(
  rows: readonly ConversationListItem[],
  page: readonly ConversationListItem[],
): readonly ConversationListItem[] {
  const shown = new Set(rows.map((row) => row.conversationId))
  return [...rows, ...page.filter((row) => !shown.has(row.conversationId))]
}

function createListStore(
  options: Omit<ConversationListOptions, 'headers'>,
  headers: RequestHeaders,
): ListStore {
  let state = INITIAL_STATE
  let cursor: string | undefined
  let loading: AbortController | undefined
  // Set only while a component is subscribed.
  let onChange: (() => void) | undefined

  function set(next: ListState): void {
    state = next
    onChange?.()
  }

  /**
   * Adds pages to `rows`, starting at `from`, until there are `enough` rows or
   * no more pages. It takes a loop because a page can be empty with more after
   * it, when the host skips conversations the user may not read. Replaces any
   * load already on its way.
   */
  async function load(
    from: string | undefined,
    rows: readonly ConversationListItem[],
    enough: number,
  ): Promise<void> {
    loading?.abort()
    const mine = new AbortController()
    loading = mine
    set({ ...state, loading: true, error: undefined })
    let loaded = rows
    let next = from
    try {
      do {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each page names the next one
        const page = await listConversations({
          ...options,
          headers,
          signal: mine.signal,
          ...(next === undefined ? {} : { cursor: next }),
        })
        loaded = withPage(loaded, page.conversations)
        next = page.nextCursor
      } while (next !== undefined && loaded.length < enough)
    } catch (error) {
      if (mine.signal.aborted) return
      loading = undefined
      set({
        ...state,
        loading: false,
        error: error instanceof Error ? error : new Error(String(error)),
      })
      return
    }
    if (mine.signal.aborted) return
    loading = undefined
    cursor = next
    set({ conversations: loaded, loading: false, hasMore: next !== undefined, error: undefined })
  }

  async function refresh(): Promise<void> {
    if (onChange === undefined) return
    await load(undefined, [], Math.max(1, state.conversations.length))
  }

  async function loadMore(): Promise<void> {
    if (onChange === undefined || loading !== undefined || cursor === undefined) return
    await load(cursor, state.conversations, state.conversations.length + 1)
  }

  return {
    subscribe(listener) {
      onChange = listener
      void refresh()
      return () => {
        onChange = undefined
        loading?.abort()
        loading = undefined
      }
    },
    getState: () => state,
    loadMore,
    refresh,
  }
}

/**
 * Lists the signed-in user's conversations, for a history list beside a chat.
 *
 * The first page loads when the component mounts. The list does not follow the
 * server by itself, so call `refresh` when something may have changed, such as
 * after a message is sent. A new `baseUrl`, `agent`, `archived` or `limit`
 * starts a new list. New `headers` do not: every request reads the latest ones.
 *
 * @stable
 */
export function useConversationList(options: ConversationListOptions): ConversationList {
  const { baseUrl, agent, archived, limit } = options

  // Called before the subscription below, so a change of options and headers in
  // one render asks with the new headers.
  const headers = useLatestHeaders(options.headers)

  const store = useMemo(
    () =>
      createListStore(
        {
          baseUrl,
          ...(agent === undefined ? {} : { agent }),
          ...(archived === undefined ? {} : { archived }),
          ...(limit === undefined ? {} : { limit }),
        },
        headers,
      ),
    [baseUrl, agent, archived, limit, headers],
  )

  const state = useSyncExternalStore(store.subscribe, store.getState, () => INITIAL_STATE)

  return useMemo(
    () => ({ ...state, loadMore: store.loadMore, refresh: store.refresh }),
    [state, store],
  )
}
