# @rharvey/whorl-testing/advanced

The advanced exports that go with `@rharvey/whorl-testing`: the parts a provider, a store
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

***

### wordPdf()

```ts
function wordPdf(word): Uint8Array;
```

**`Advanced`**

A one-page PDF whose only text reads `The secret word is <word>.` Use a word
a model could not guess, so a reply that names it proves the model read the
document.

#### Parameters

##### word

`string`

#### Returns

`Uint8Array`

***

### wordPng()

```ts
function wordPng(word): Uint8Array;
```

**`Advanced`**

A PNG of `word` in black block capitals on white. The word holds the
letters A to Z and nothing else. Use a word a model could not
guess, so a reply that names it proves the model read the image.

#### Parameters

##### word

`string`

#### Returns

`Uint8Array`
