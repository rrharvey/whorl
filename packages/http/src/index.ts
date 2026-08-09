/**
 * An HTTP host for a Whorl agent: SSE for what the client may see, plain
 * request/response for the commands that drive a run.
 *
 * No transport-agnostic parts of this belong to `packages/run` or
 * `packages/conversation` — those stay provider- and transport-free. This
 * package is the shell a real server wires up: bring a `StorageDriver`, a
 * `Renderer`/`ModelAdapter` pair, and get back a plain `node:http`
 * `RequestListener`.
 */

export { createHttpHost, type HttpHost, type HttpHostOptions } from './host.js'
