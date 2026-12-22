/**
 * An HTTP host for a Whorl agent: SSE for what the client may see, plain
 * request/response for the commands that drive a run.
 *
 * No transport-agnostic parts of this belong to `packages/run` or
 * `packages/conversation` — those stay provider- and transport-free. This
 * package is the shell a real server wires up: bring a `StorageDriver`, a
 * `Renderer`/`ModelAdapter` pair, and get back the routes as a Web-standard
 * `fetch` handler and as a `node:http` `RequestListener`.
 *
 * @packageDocumentation
 */

export {
  createHttpHost,
  type HttpHost,
  type HttpHostAgent,
  type HttpHostLog,
  type HttpHostOptions,
  type HttpHostSharedOptions,
  type MultiAgentHostOptions,
  type SingleAgentHostOptions,
} from './host.js'

export { DEFAULT_UPLOAD_MEDIA_TYPES, type UploadOptions } from './uploads.js'

export {
  IdentityRejectedError,
  insecureLocalDevIdentity,
  type IdentityRequest,
  type IdentityResolver,
  type ResolvedIdentity,
} from './identity.js'

export {
  startedByCaller,
  type ConversationAccessCheck,
  type ConversationAccessRequest,
  type ConversationAction,
} from './access.js'

// `HttpHostOptions.bus` asks for a `DeltaBus`, so a caller has to be able to
// name one. `RunBus` is the in-process implementation, exported for a host
// sharing one bus across several hosts.
export { RunBus, type DeltaBus, type RunBusListener } from './run-bus.js'
