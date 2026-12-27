# @rharvey/whorl/conversation/advanced

The advanced exports that go with `@rharvey/whorl/conversation`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Variables

### EMPTY\_TREE

```ts
const EMPTY_TREE: ConversationTree;
```

**`Advanced`**

The tree of a conversation with no events.

## Functions

### applyEvent()

```ts
function applyEvent(tree, event): ConversationTree;
```

**`Advanced`**

Folds one durable event into the tree, returning the tree it produces.

Returns the tree it was given when the event does not apply: an unknown type,
a duplicate node, a parent that is not here yet, a move to a node that does
not exist.

#### Parameters

##### tree

[`ConversationTree`](../conversation.md#conversationtree)

##### event

[`DurableEvent`](../events.md#durableevent)

#### Returns

[`ConversationTree`](../conversation.md#conversationtree)

***

### conversationAgent()

```ts
function conversationAgent(driver, scope): Promise<string | undefined>;
```

**`Advanced`**

The agent a conversation is bound to, read off seq 1 of its stream.
Undefined for a conversation with no binding, and for one that does not
exist.

#### Parameters

##### driver

[`StorageDriver`](../log.md#storagedriver)

##### scope

[`ConversationScope`](../log.md#conversationscope)

#### Returns

`Promise`\<`string` \| `undefined`\>

***

### foldStream()

```ts
function foldStream(
   driver, 
   stream, 
   through?, 
   batchSize?
): Promise<ConversationTree>;
```

**`Advanced`**

Reads a stream from the start and folds it, stopping after `through`.

Pages until a short batch comes back, the same loop `readAll` in
`@rharvey/whorl-testing` uses. There is no checkpoint here yet; a
conversation is small enough to fold whole, and `saveCheckpoint` is for
projections that span every stream in a tenant.

#### Parameters

##### driver

[`StorageDriver`](../log.md#storagedriver)

##### stream

[`StreamId`](../log.md#streamid)

##### through?

`number` = `Number.MAX_SAFE_INTEGER`

##### batchSize?

`number` = `256`

#### Returns

`Promise`\<[`ConversationTree`](../conversation.md#conversationtree)\>

***

### isAgentName()

```ts
function isAgentName(name): boolean;
```

**`Advanced`**

Whether a host may write this name into the log as an agent's: letters,
digits, `.`, `_` and `-`, starting with a letter or digit, at most 64
characters.

#### Parameters

##### name

`string`

#### Returns

`boolean`
