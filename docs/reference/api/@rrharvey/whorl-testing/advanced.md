# @rrharvey/whorl-testing/advanced

The advanced exports that go with `@rrharvey/whorl-testing`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Functions

### readAll()

```ts
function readAll(
   driver, 
   stream, 
   batchSize?
): Promise<LogRecord[]>;
```

**`Advanced`**

Reads a whole stream by looping until a short batch comes back.

#### Parameters

##### driver

[`StorageDriver`](../whorl/log.md#storagedriver)

##### stream

[`StreamId`](../whorl/log.md#streamid)

##### batchSize?

`number` = `2`

#### Returns

`Promise`\<[`LogRecord`](../whorl/log.md#logrecord)[]\>
