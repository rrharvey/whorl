/**
 * The advanced exports that go with `@rrharvey/whorl/conversation`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { applyEvent, EMPTY_TREE, foldStream } from './fold.js'
export { conversationAgent } from './agents.js'
