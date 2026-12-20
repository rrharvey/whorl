# @rrharvey/whorl-testing/stores/advanced

The advanced exports that go with `@rrharvey/whorl-testing/stores`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Interfaces

### HostRecordStoreFamily

**`Advanced`**

What a host record store hands the shared tests: a way to open fresh storage
and a store on top of it.

#### Type Parameters

##### TStorage

`TStorage`

#### Methods

##### close()?

```ts
close?(storage): Promise<void>;
```

Closes what `fresh`'s function opened. Leave it out when there is nothing to close.

###### Parameters

###### storage

`TStorage`

###### Returns

`Promise`\<`void`\>

##### fresh()

```ts
fresh(): Promise<() => Promise<TStorage>>;
```

Starts a case on storage nothing else has touched, and returns a function
that opens it. The cases call that function a second time, after closing
the first, to stand in for a restart. So every call must open the same
storage.

###### Returns

`Promise`\<() => `Promise`\<`TStorage`\>\>

##### open()

```ts
open(storage): Promise<HostRecordStore>;
```

###### Parameters

###### storage

`TStorage`

###### Returns

`Promise`\<[`HostRecordStore`](../../whorl/metrics.md#hostrecordstore)\>

## Functions

### runHostRecordStoreConformance()

```ts
function runHostRecordStoreConformance<TStorage>(name, family): void;
```

**`Advanced`**

Registers the shared vitest cases that every host record store must pass.
Call it from a test file, once per store.

#### Type Parameters

##### TStorage

`TStorage`

#### Parameters

##### name

`string`

##### family

[`HostRecordStoreFamily`](#hostrecordstorefamily)\<`TStorage`\>

#### Returns

`void`
