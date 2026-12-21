# @rharvey/whorl-testing

Conformance kits, on vitest, for anyone writing their own storage or model provider for
[Whorl](https://www.npmjs.com/package/@rharvey/whorl). Each kit runs the same cases the
built-in drivers and providers pass, so a new driver, store family or provider proves it
behaves the same way.

```sh
pnpm add -D @rharvey/whorl-testing vitest
```

- `runDriverConformance` and `runCrashConformance` qualify a storage driver.
- `@rharvey/whorl-testing/stores` qualifies a family of durable stores.
- `@rharvey/whorl-testing/providers` qualifies a model provider against recorded exchanges
  with its API ([writing a provider](https://github.com/rrharvey/whorl/blob/main/docs/writing-a-provider.md)).

You only need this package to build storage or a provider. To test an agent, use the scripted model in
`@rharvey/whorl/testing` ([testing an agent](https://github.com/rrharvey/whorl/blob/main/docs/testing.md)). The
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-testing.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
