# @rrharvey/whorl/sqlite/advanced

The advanced exports that go with `@rrharvey/whorl/sqlite`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Variables

### DEFAULT\_DATABASE\_PATH

```ts
const DEFAULT_DATABASE_PATH: "data/whorl.db" = 'data/whorl.db';
```

**`Advanced`**

Where a host's log lives unless it says otherwise.
