'use client'

// The line above marks this module as browser code for frameworks that render
// components on the server, such as Next.js. It has to come first in the file.

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  createConversationClient,
  pathTo,
  type ClientState,
  type ConversationClient,
  type ConversationClientOptions,
  type RequestHeaders,
} from '@rharvey/whorl/browser'
import { EMPTY_TREE } from '@rharvey/whorl/browser/advanced'
import type { ClientContent } from '@rharvey/whorl/client'
import type { ToolCallId } from '@rharvey/whorl/events'

/**
 * The tool call a paused run waits on, ready to show to the user.
 *
 * @stable
 */
export interface PausedToolCall {
  readonly toolCallId: ToolCallId
  /**
   * What the run waits for. Send a `result` with `answerToolCall`, and an
   * `approval` with `decideToolCall`.
   */
  readonly waitingFor: 'result' | 'approval'
  /** The tool's name. `undefined` until the message that asked for the call arrives. */
  readonly name: string | undefined
  /**
   * The call's arguments, as JSON text in one content part. Its `kind` is
   * `redacted` when the host does not show tool arguments to a browser.
   */
  readonly arguments: ClientContent | undefined
}

/**
 * What {@link useConversation} returns: the conversation's current state, and
 * the functions that act on it. The functions keep the same identity for as
 * long as the component shows the same conversation, so they are safe in a
 * dependency list.
 *
 * @stable
 */
export interface Conversation
  extends ClientState, Omit<ConversationClient, 'getState' | 'subscribe' | 'close'> {
  /** The tool call the active run waits on, or `undefined` when it waits on none. */
  readonly pausedToolCall: PausedToolCall | undefined
}

/**
 * What the hook returns before the connection opens, on the server and in the
 * first browser render. Both renders must match for React to hydrate the page.
 */
const INITIAL_STATE: ClientState = {
  connectionStatus: 'connecting',
  messages: [],
  tree: EMPTY_TREE,
  activeRun: undefined,
  pendingToolCalls: [],
  streamingText: undefined,
  unsupportedProtocol: undefined,
  accessDenied: undefined,
}

type Actions = Omit<ConversationClient, 'getState' | 'subscribe' | 'close'>

interface ConversationStore {
  /** Connects, and returns the function that disconnects. */
  readonly subscribe: (onChange: () => void) => () => void
  readonly getState: () => ClientState
  readonly actions: Actions
}

/**
 * One conversation, connected only while a component is subscribed.
 *
 * A client connects as soon as it is created and cannot reopen once closed.
 * So the store creates it on subscribe and never during a render, because
 * React may render a component and throw the result away. React also
 * subscribes a second time after it hides and shows a component again, and in
 * development under strict mode. Each time gets a new client.
 */
function createStore(
  options: Omit<ConversationClientOptions, 'headers'>,
  currentHeaders: () => RequestHeaders | undefined,
): ConversationStore {
  // Kept after a disconnect, so an upload that finishes while the component is
  // leaving the page can still send the message it belongs to.
  let client: ConversationClient | undefined

  function connected(): ConversationClient {
    if (client === undefined) {
      throw new Error(
        'the conversation is not connected yet: call this from an event handler, or from an effect in the component that calls useConversation',
      )
    }
    return client
  }

  return {
    subscribe(onChange) {
      const opened = createConversationClient({
        ...options,
        headers: async () => {
          const headers = currentHeaders()
          return (typeof headers === 'function' ? await headers() : headers) ?? {}
        },
      })
      client = opened
      const stop = opened.subscribe(onChange)
      return () => {
        stop()
        opened.close()
      }
    },
    getState: () => client?.getState() ?? INITIAL_STATE,
    // Each one is async, so a call made too early rejects like any other
    // failed request and never throws into the caller's render.
    actions: {
      sendMessage: async (text, sendOptions) => await connected().sendMessage(text, sendOptions),
      uploadFile: async (file) => await connected().uploadFile(file),
      fetchFile: async (uri) => await connected().fetchFile(uri),
      answerToolCall: async (id, result) => await connected().answerToolCall(id, result),
      decideToolCall: async (id, decision) => await connected().decideToolCall(id, decision),
      cancelActiveRun: async () => await connected().cancelActiveRun(),
      viewPath: (node) => pathTo(client?.getState().tree ?? EMPTY_TREE, node),
    },
  }
}

/**
 * The call the active run waits on. Its name and arguments come from the
 * assistant message that asked for it, because `pendingToolCalls` starts empty
 * again after a dropped connection and the message does not.
 */
function pausedToolCallOf(state: ClientState): PausedToolCall | undefined {
  const toolCallId = state.activeRun?.pausedToolCallId
  if (toolCallId === undefined) return undefined
  const call =
    state.messages
      .flatMap((message) => message.toolCalls ?? [])
      .find((candidate) => candidate.toolCallId === toolCallId) ??
    state.pendingToolCalls.find((candidate) => candidate.toolCallId === toolCallId)
  return {
    toolCallId,
    waitingFor: state.activeRun?.pausedFor ?? 'result',
    name: call?.name,
    arguments: call?.arguments,
  }
}

/**
 * Opens a conversation and keeps the component current with it.
 *
 * The connection opens when the component mounts and closes when it unmounts.
 * A new `baseUrl`, `conversationId` or `agent` closes it and opens the other
 * conversation. New `headers` do not: every request reads the latest ones, so
 * an inline object or function is fine.
 *
 * Call it once per conversation on the page and pass the result down, because
 * each call opens its own connection.
 *
 * @stable
 */
export function useConversation(options: ConversationClientOptions): Conversation {
  const { baseUrl, conversationId, agent, headers } = options

  const latestHeaders = useRef(headers)
  // Declared before the subscription below, so a change of conversation and
  // headers in one render connects with the new headers.
  useEffect(() => {
    latestHeaders.current = headers
  }, [headers])

  const store = useMemo(
    () =>
      createStore(
        { baseUrl, conversationId, ...(agent === undefined ? {} : { agent }) },
        () => latestHeaders.current,
      ),
    [baseUrl, conversationId, agent],
  )

  const state = useSyncExternalStore(store.subscribe, store.getState, () => INITIAL_STATE)

  return useMemo(
    () => ({ ...state, pausedToolCall: pausedToolCallOf(state), ...store.actions }),
    [state, store],
  )
}
