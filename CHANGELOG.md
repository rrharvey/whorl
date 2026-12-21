# Changelog

Each release of the Whorl packages, newest first. All six packages share one version. The
GitHub release for each version shows these notes, then the pull requests it includes.

## 0.2.0

**Breaking:** the HTTP host is same-origin by default and sends no CORS headers, so a browser
refuses pages from another site. A host whose pages come from another origin sets the new
`allowedOrigins` option on `createHttpHost`: `'*'` for any origin without credentials, or a
list of origins that may send credentials.

Every package now has a README on its npm page.

## 0.1.0

The first public release, on npm under the `@rharvey` scope. It holds the agent loop, storage
on SQLite, memory or Postgres, HTTP hosting with a browser client, evals, the `whorl-dev`
command with its web UI, providers for Anthropic and OpenAI, and the conformance kits for
writing your own storage.

A turn result says how the turn ended in `status`: `completed`, `failed` or `suspended`.
