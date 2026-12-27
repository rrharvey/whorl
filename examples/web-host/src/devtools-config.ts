/**
 * What `whorl-dev` loads to run beside this server.
 *
 * It names the file the server writes its log to, so a message sent on the page
 * shows up in the dev tools. It names the same agent too. With it, the dev tools
 * can rebuild each request and check it against the log, and you can also chat
 * with the agent there.
 *
 * DEVELOPMENT ONLY. The dev tools have no login and show every conversation.
 */

import { agentServeConfig } from '@rharvey/whorl'
import { agent, provider } from './agent.js'
import { secretHashKey } from './secret-key.js'
import { SQLITE_PATH } from './storage.js'

if ((process.env['WHORL_POSTGRES_URL'] ?? '') !== '') {
  // Without this, the dev tools would open an empty SQLite file and show nothing.
  throw new Error(
    'whorl-dev reads SQLite, and WHORL_POSTGRES_URL is set. Unset it, or start the dev tools ' +
      'with createDevtoolsServer and your Postgres driver.',
  )
}

const config = agentServeConfig(agent, { provider: provider(), db: SQLITE_PATH })

export default {
  ...config,
  // The server's own key. Left out, `whorl-dev` would make a second one for this log.
  hostOptions: { ...config.hostOptions, secretHashKey: secretHashKey() },
}
