# @rrharvey/whorl/diagnostics/advanced

The advanced exports that go with `@rrharvey/whorl/diagnostics`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Functions

### messageOf()

```ts
function messageOf(error): string;
```

**`Advanced`**

The message of a thrown value, whether or not it is an `Error`.

#### Parameters

##### error

`unknown`

#### Returns

`string`

***

### sampleRate()

```ts
function sampleRate(rate): Sampler;
```

**`Advanced`**

Keeps `rate` of all traces, as a fraction from 0 to 1.

The default elsewhere is to keep everything, because the two ways of being
wrong are not symmetric: too high costs money quietly, and too low costs an
incident loudly.

#### Parameters

##### rate

`number`

#### Returns

[`Sampler`](../diagnostics.md#sampler)
