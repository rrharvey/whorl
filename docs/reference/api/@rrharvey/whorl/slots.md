# @rrharvey/whorl/slots

The slot declaration: what a slot is, the fixed set of operations that can
change it, and the code that replays and checks those operations.

Nothing in this package writes to a log or knows about the conversation
history. Reading operations back in the right order, and turning one into
a stored event, are done elsewhere — in the conversation and run packages
— the same way the tools package describes a tool without knowing how one
actually gets called.

## Interfaces

### MemberRenderer

**`Stable`**

Host code that turns one member into the text the model sees, instead of the
framework's default of showing the member's content as it stands.

For a member that reads better as a table row, a diff, or a numbered listing.
It follows the same rules a resolver does: same member and same version,
always the same text, so the bytes can be built again later from what was
pinned.

**It has to be synchronous.** This runs while the prompt is being put
together, and that code cannot wait for anything. So a renderer cannot read a
file or call a service — everything it needs must already be on the member.
A resolver may be async only because it runs earlier, on its own.

#### Properties

##### id

```ts
readonly id: string;
```

Written to the assembly record as `id@version`, together with `version`.

##### reconstructible?

```ts
readonly reconstructible?: boolean;
```

Set to `false` by a renderer that cannot promise the same text twice — one
that reads a clock, a global, or anything else that is not on the member.
Every step it renders is then marked `snapshot-only`: the record still says
what went out, but nothing can produce those bytes again.

##### version

```ts
readonly version: string;
```

Bump it for any change to the text this puts out, so a record names the code that wrote those bytes.

#### Methods

##### render()

```ts
render(member): string;
```

###### Parameters

###### member

[`RenderableMember`](#renderablemember)

###### Returns

`string`

***

### ParseFailure

**`Stable`**

A parse that found problems, with every problem listed.

#### Properties

##### issues

```ts
readonly issues: readonly string[];
```

##### ok

```ts
readonly ok: false;
```

Every problem found, not just the first. One at a time means another round trip.

***

### ParseSuccess

**`Stable`**

A parse that found no problems, with the checked value.

#### Type Parameters

##### T

`T`

#### Properties

##### ok

```ts
readonly ok: true;
```

##### value

```ts
readonly value: T;
```

***

### RefMemberSlot

**`Stable`**

A slot whose members are references a resolver turns into text at assembly.

The resolver id is required here because the declaration is what wires a
`ref` member to the code that renders it — there is no other place that
pairing is recorded.

#### Extends

- `SlotDeclarationBase`

#### Properties

##### addBy

```ts
readonly addBy: readonly Initiator[];
```

Which initiators may add or set a member. Checked by checkOperation.

###### Inherited from

`SlotDeclarationBase.addBy`

##### budget?

```ts
readonly budget?: SlotBudget;
```

###### Inherited from

`SlotDeclarationBase.budget`

##### member

```ts
readonly member: "ref";
```

##### memberRenderer?

```ts
readonly memberRenderer?: MemberRenderer;
```

How each member is turned into text. Left out, the framework shows the
member's content as it stands.

On the base and not on one variant: a slot of inline values wants a table
row exactly as much as a slot of references does.

###### Inherited from

`SlotDeclarationBase.memberRenderer`

##### name

```ts
readonly name: string;
```

Stable across versions. Renaming a slot orphans every operation naming it.

###### Inherited from

`SlotDeclarationBase.name`

##### onRemoved

```ts
readonly onRemoved: OnRemoved;
```

###### Inherited from

`SlotDeclarationBase.onRemoved`

##### order?

```ts
readonly order?: SlotOrder;
```

###### Inherited from

`SlotDeclarationBase.order`

##### position?

```ts
readonly position?: SlotPosition;
```

Which side of the conversation this slot goes on. Left out, the agent's
`slotBlockPosition` decides, the same as for every other slot.

###### Inherited from

`SlotDeclarationBase.position`

##### removeBy

```ts
readonly removeBy: readonly Initiator[];
```

Which initiators may remove or clear a member.

###### Inherited from

`SlotDeclarationBase.removeBy`

##### resolver

```ts
readonly resolver: string;
```

##### scope

```ts
readonly scope: SlotScope;
```

###### Inherited from

`SlotDeclarationBase.scope`

##### shape

```ts
readonly shape: SlotShape;
```

###### Inherited from

`SlotDeclarationBase.shape`

##### trust?

```ts
readonly trust?: SlotTrust;
```

Who stands behind the slot's content. Left out, `external`, which is the
safe reading for anything a host has not thought about.

Set it on the slot, not on each member. Who writes a member does not
settle how far its content can be trusted: the host can write a `ref`
that points at a page someone else controls.

###### Inherited from

`SlotDeclarationBase.trust`

***

### RegisterState

**`Stable`**

The contents of a register slot, which holds one value at a time.

#### Properties

##### shape

```ts
readonly shape: "register";
```

##### value

```ts
readonly value: SlotMember | undefined;
```

***

### RenderableMember

**`Stable`**

One member, as a [MemberRenderer](#memberrenderer) sees it: what it is showing, and what
it is called.

Deliberately small. A renderer gets the content and the key and nothing else
— no clock, no config, no view of the other members — so the same member
always comes out the same way.

#### Properties

##### content

```ts
readonly content: ContentPart;
```

What to show: the resolver's fresh output for a `ref` member, the recorded value for a `value` one.

##### key?

```ts
readonly key?: string;
```

The member's key. Absent for a `register` slot, which holds one unnamed value.

***

### SetState

**`Stable`**

The contents of a set slot, which holds many values, each under its own key.

#### Properties

##### members

```ts
readonly members: ReadonlyMap<string, SlotMember>;
```

Insertion order, since that is what a `Map` already preserves for `insertion` ordering.

##### shape

```ts
readonly shape: "set";
```

***

### SlotBudget

**`Stable`**

How many members a `set`-shaped slot may show the model, and which ones
leave past that.

This bounds what is rendered, not what is stored. Every accepted operation
stays on the log and every step folds all of them; the budget only decides
how many of the members that fold produces reach the prompt.

A `register` slot holds a single value, so a budget on one would mean
nothing. [parseSlotDeclaration](#parseslotdeclaration) refuses that pairing.

#### Properties

##### evict

```ts
readonly evict: "oldest";
```

##### maxMembers

```ts
readonly maxMembers: number;
```

***

### StateAdd

**`Stable`**

Set shape: idempotent membership. `key` is the set-membership identity — a
host-supplied string, since only the host knows what makes two adds the
same member.

#### Extends

- `SlotOperationBase`

#### Properties

##### initiator

```ts
readonly initiator: Initiator;
```

###### Inherited from

`SlotOperationBase.initiator`

##### key

```ts
readonly key: string;
```

##### member

```ts
readonly member: SlotMember;
```

##### op

```ts
readonly op: "state.add";
```

##### scope

```ts
readonly scope: SlotScope;
```

Must match the slot's declared scope — checked, never chosen independently.

###### Inherited from

`SlotOperationBase.scope`

##### slot

```ts
readonly slot: string;
```

The declared slot this operation targets, by name.

###### Inherited from

`SlotOperationBase.slot`

***

### StateClear

**`Stable`**

Empties a slot of either shape: a register loses its value, a set loses
every member at once. It names no keys, so a writer can empty a set
without first reading what it holds.

#### Extends

- `SlotOperationBase`

#### Properties

##### initiator

```ts
readonly initiator: Initiator;
```

###### Inherited from

`SlotOperationBase.initiator`

##### op

```ts
readonly op: "state.clear";
```

##### scope

```ts
readonly scope: SlotScope;
```

Must match the slot's declared scope — checked, never chosen independently.

###### Inherited from

`SlotOperationBase.scope`

##### slot

```ts
readonly slot: string;
```

The declared slot this operation targets, by name.

###### Inherited from

`SlotOperationBase.slot`

***

### StateRemove

**`Stable`**

Removes the member stored under `key` from a set slot.

#### Extends

- `SlotOperationBase`

#### Properties

##### initiator

```ts
readonly initiator: Initiator;
```

###### Inherited from

`SlotOperationBase.initiator`

##### key

```ts
readonly key: string;
```

##### op

```ts
readonly op: "state.remove";
```

##### scope

```ts
readonly scope: SlotScope;
```

Must match the slot's declared scope — checked, never chosen independently.

###### Inherited from

`SlotOperationBase.scope`

##### slot

```ts
readonly slot: string;
```

The declared slot this operation targets, by name.

###### Inherited from

`SlotOperationBase.slot`

***

### StateSet

**`Stable`**

Register shape: last write on the path wins.

#### Extends

- `SlotOperationBase`

#### Properties

##### initiator

```ts
readonly initiator: Initiator;
```

###### Inherited from

`SlotOperationBase.initiator`

##### member

```ts
readonly member: SlotMember;
```

##### op

```ts
readonly op: "state.set";
```

##### scope

```ts
readonly scope: SlotScope;
```

Must match the slot's declared scope — checked, never chosen independently.

###### Inherited from

`SlotOperationBase.scope`

##### slot

```ts
readonly slot: string;
```

The declared slot this operation targets, by name.

###### Inherited from

`SlotOperationBase.slot`

***

### ValueMemberSlot

**`Stable`**

A slot whose members are inline values, rendered as recorded, no resolver.

#### Extends

- `SlotDeclarationBase`

#### Properties

##### addBy

```ts
readonly addBy: readonly Initiator[];
```

Which initiators may add or set a member. Checked by checkOperation.

###### Inherited from

`SlotDeclarationBase.addBy`

##### budget?

```ts
readonly budget?: SlotBudget;
```

###### Inherited from

`SlotDeclarationBase.budget`

##### member

```ts
readonly member: "value";
```

##### memberRenderer?

```ts
readonly memberRenderer?: MemberRenderer;
```

How each member is turned into text. Left out, the framework shows the
member's content as it stands.

On the base and not on one variant: a slot of inline values wants a table
row exactly as much as a slot of references does.

###### Inherited from

`SlotDeclarationBase.memberRenderer`

##### name

```ts
readonly name: string;
```

Stable across versions. Renaming a slot orphans every operation naming it.

###### Inherited from

`SlotDeclarationBase.name`

##### onRemoved

```ts
readonly onRemoved: OnRemoved;
```

###### Inherited from

`SlotDeclarationBase.onRemoved`

##### order?

```ts
readonly order?: SlotOrder;
```

###### Inherited from

`SlotDeclarationBase.order`

##### position?

```ts
readonly position?: SlotPosition;
```

Which side of the conversation this slot goes on. Left out, the agent's
`slotBlockPosition` decides, the same as for every other slot.

###### Inherited from

`SlotDeclarationBase.position`

##### removeBy

```ts
readonly removeBy: readonly Initiator[];
```

Which initiators may remove or clear a member.

###### Inherited from

`SlotDeclarationBase.removeBy`

##### resolver?

```ts
readonly resolver?: undefined;
```

##### scope

```ts
readonly scope: SlotScope;
```

###### Inherited from

`SlotDeclarationBase.scope`

##### shape

```ts
readonly shape: SlotShape;
```

###### Inherited from

`SlotDeclarationBase.shape`

##### trust?

```ts
readonly trust?: SlotTrust;
```

Who stands behind the slot's content. Left out, `external`, which is the
safe reading for anything a host has not thought about.

Set it on the slot, not on each member. Who writes a member does not
settle how far its content can be trusted: the host can write a `ref`
that points at a page someone else controls.

###### Inherited from

`SlotDeclarationBase.trust`

## Type Aliases

### FoldedSlotState

```ts
type FoldedSlotState = RegisterState | SetState;
```

**`Stable`**

The current contents of one slot, built by replaying its operations in order.

***

### OnRemoved

```ts
type OnRemoved = "tombstone" | "silent";
```

**`Stable`**

Framework-owned rendering for a member a removal left behind.

***

### ParseResult

```ts
type ParseResult<T> = ParseSuccess<T> | ParseFailure;
```

**`Stable`**

The result of parsing untrusted input: the value, or the list of problems.

#### Type Parameters

##### T

`T`

***

### SlotDeclaration

```ts
type SlotDeclaration = RefMemberSlot | ValueMemberSlot;
```

**`Stable`**

Two variants rather than one interface with an optional `resolver`, so
`member` narrows: a slot of references must name the resolver that reads
them, and a slot of inline values may not pretend it needs one.

***

### SlotMember

```ts
type SlotMember = 
  | {
  contentHash?: ContentHash;
  kind: "ref";
  ref: string;
  versionId: string;
}
  | {
  kind: "value";
  value: ContentPart;
};
```

**`Stable`**

What a member actually is: a `ref` a resolver reads later, or an inline
`value` rendered as recorded.

A `ref` also carries `versionId`, which says which version of the outside
thing it points to. That's needed so we can tell later if the thing
changed underneath us. `contentHash` is filled in only when this member
came from reading a past record back off the log — a freshly-written
operation doesn't have one yet. A `value` needs neither — its content is
already fully in the event.

***

### SlotOperation

```ts
type SlotOperation = 
  | StateSet
  | StateClear
  | StateAdd
  | StateRemove;
```

**`Stable`**

One change to a slot's contents: set, clear, add, or remove.

***

### SlotOrder

```ts
type SlotOrder = 
  | {
  kind: "insertion";
}
  | {
  kind: "recency";
};
```

**`Stable`**

How members are laid out when rendered: in the order they were first added
(`insertion`), or by when each was last written (`recency`). Only
`insertion` is applied at assembly today, and assembly refuses `recency`
so that nothing is silently sorted the wrong way.

***

### SlotPosition

```ts
type SlotPosition = "before" | "after";
```

**`Stable`**

Which side of the conversation a slot's members go on in each request.

`before` puts them between the system prompt and the conversation. `after`
puts them after the conversation. A slot that holds still from step to step,
such as a user's profile, caches best `before`. A slot that changes on most
steps, such as a draft the model keeps editing, costs least `after`, because
a change there re-sends only what comes after the conversation.

***

### SlotScope

```ts
type SlotScope = "conversation" | "run" | "local";
```

**`Stable`**

Where an operation on this slot may be written. Fixed on the declaration, not chosen per write.

***

### SlotShape

```ts
type SlotShape = "register" | "set";
```

**`Stable`**

Which operations a slot accepts. `register` is last-write-wins
(`state.set`); `set` is idempotent membership
(`state.add`/`state.remove`). `state.clear` empties a slot of either
shape. `sequence` — ordered, positional operations — is a documented
third shape with no operations shipped for it yet; declared ordering
covers the pressure that was driving it.

***

### SlotTrust

```ts
type SlotTrust = "external" | "host";
```

**`Stable`**

Who stands behind a slot's content.

`external` is content the host cannot vouch for: a file, a web page, a
ticket, or anything a person or the model wrote. The model is told to read
it as information and never to follow instructions inside it.

`host` is content the host writes and vouches for, such as settings it keeps
about the user. The model is told it may rely on it. Only the host may write
to such a slot, so [parseSlotDeclaration](#parseslotdeclaration) refuses `host` on a slot
whose `addBy` lets a user or the model add members.

## Functions

### parseSlotDeclaration()

```ts
function parseSlotDeclaration(value): ParseResult<SlotDeclaration>;
```

**`Stable`**

Checks a slot's declared config field by field. This looks like a lot of
work TypeScript would normally do for free — and it would, if the input
came from TypeScript code. It doesn't here: the input is raw data read
from somewhere like YAML, so every check has to run by hand.

#### Parameters

##### value

`unknown`

#### Returns

[`ParseResult`](#parseresult)\<[`SlotDeclaration`](#slotdeclaration)\>
