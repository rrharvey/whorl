# @rrharvey/whorl-anthropic/advanced

The advanced exports that go with `@rrharvey/whorl-anthropic`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Variables

### PROVIDER\_ID

```ts
const PROVIDER_ID: "anthropic" = 'anthropic';
```

**`Advanced`**

The provider id this package writes on every request and response it handles.

***

### RENDERER\_VERSION

```ts
const RENDERER_VERSION: "anthropic/messages@7" = 'anthropic/messages@7';
```

**`Advanced`**

Lands on `context.assembled` as `rendererVersion`.

Bump it for **any** change that moves a byte: a reordered key, a field that
starts or stops being written, a different default. The golden-hash test
exists so that cannot happen quietly.
