/**
 * The advanced exports that go with `@rharvey/whorl/conversation`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { applyEvent, EMPTY_TREE, foldStream } from './fold.js'
export { conversationAgent, isAgentName } from './agents.js'
