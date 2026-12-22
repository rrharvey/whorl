# 0070. The React hook owns its client and connects on subscribe

**Status:** accepted. Recorded on 2026-12-22, when `@rharvey/whorl-react` and
[`react.md`](../react.md) were added for
[#125](https://github.com/rrharvey/whorl/issues/125).

## Context

The browser client is a plain `getState` and `subscribe` object, so every React team wrote
the same small hook over it. The obvious version has a trap. `createConversationClient`
opens its connection as soon as it is called, and a closed client cannot reopen. React may
render a component and throw the result away, and it subscribes twice in strict mode. A
client made during a render can leak a connection, and one closed by the first cleanup
stays dead.

## Decision

One package, `@rharvey/whorl-react`, exports one hook, `useConversation(options)`.

- **The hook creates the client when React subscribes**, and closes it when React
  unsubscribes. Each subscription gets a new client. A render on a server never connects.
- **The options that name a conversation reconnect, and `headers` do not.** Every request
  reads the latest headers through a function, so an inline object cannot cause a loop of
  reconnects.
- **The hook returns the client's own state and functions, by their own names.** It adds
  only `pausedToolCall`, which joins the paused call's id with its name.
- **React is a peer dependency**, so an app and the hook share one copy.

## Consequences

- Whorl ships a seventh package. It follows the rule in
  [0055](./0055-whorl-ships-as-six-packages.md): it brings an outside library, so it is
  its own package.
- Two components that call the hook for one conversation open two connections.
- A function called before the component mounts rejects, because no client exists yet.

## Options rejected

- **A hook that takes a client the app made.** The app would then own the strict mode and
  cleanup problem the hook exists to solve.
- **A provider component with a context.** A host can add one in a few lines, and many
  pages do not need it.
- **Ready-made chat components.** Every app has its own design, and markup would tie
  Whorl to a styling choice.
