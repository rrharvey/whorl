# @rrharvey/whorl-run/testing

A scripted model for testing an agent without an API key.

`scriptedModel` returns a renderer and an adapter that stand in for a real
provider. The renderer writes each request as plain JSON, and the adapter
answers each step from a script: fixed text, tool calls, or a function that
reads the request and decides.

```ts
import { scriptedModel } from '@rrharvey/whorl-run/testing'

const model = scriptedModel([
  { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
  { text: 'Sunny in Lisbon.' },
])
```

## Interfaces

### ScriptedAnswer

One answer from the scripted model.

#### Properties

##### calls?

```ts
readonly calls?: readonly ScriptedCall[];
```

Tool calls to ask for. An answer with calls makes the run take another step.

##### text?

```ts
readonly text?: string;
```

The reply text. Defaults to `hi there` when the answer asks for no calls.

***

### ScriptedCall

A tool call a script asks for.

#### Properties

##### arguments

```ts
readonly arguments: Readonly<Record<string, unknown>>;
```

Sent to the tool as JSON.

##### name

```ts
readonly name: string;
```

***

### ScriptedMessage

One block of a scripted request, as the script sees it.

#### Properties

##### role

```ts
readonly role: BlockRole;
```

##### text

```ts
readonly text: string;
```

The block's parts as one string. Text and slot content appear as they are,
a tool call as `name(arguments)`, and a tool result as its content.

***

### ScriptedModel

A renderer and an adapter that answer from a script, plus every request sent.

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

##### renderer

```ts
readonly renderer: Renderer;
```

##### requests

```ts
readonly requests: readonly ScriptedRequest[];
```

Every request the adapter was sent, in order, as the script saw it.

***

### ScriptedRequest

What a script function is told about the request it answers.

#### Properties

##### call

```ts
readonly call: number;
```

Which call this is in the model's life, counting from 0.

##### messages

```ts
readonly messages: readonly ScriptedMessage[];
```

Every block of the request, in order. The last one is usually what to answer.

##### model

```ts
readonly model: string;
```

##### tools

```ts
readonly tools: readonly string[];
```

The names of the tools the request offers.

## Type Aliases

### ScriptStep

```ts
type ScriptStep = 
  | ScriptedAnswer
  | ((request) => ScriptedAnswer);
```

One step of a script: a fixed answer, or a function that reads the request and answers.

## Variables

### SCRIPTED\_PROVIDER\_ID

```ts
const SCRIPTED_PROVIDER_ID: "scripted" = 'scripted';
```

The provider id the scripted renderer and adapter both carry.

***

### SCRIPTED\_RENDERER\_VERSION

```ts
const SCRIPTED_RENDERER_VERSION: "scripted/json@1" = 'scripted/json@1';
```

The scripted renderer's version, recorded on every request it renders.

## Functions

### scriptedModel()

```ts
function scriptedModel(script?): ScriptedModel;
```

A model that answers from a script, for tests and examples that need no API
key.

Pass one step to answer every call the same way, or a list to answer call 0
with the first step, call 1 with the second, and so on. The last step
repeats once the list runs out. A step that is a function reads the request
and answers it, which suits a model that has to react to what the user said.

The renderer and the adapter only work together: the adapter reads the JSON
the renderer writes.

#### Parameters

##### script?

[`ScriptStep`](#scriptstep) \| readonly [`ScriptStep`](#scriptstep)[] = `{}`

#### Returns

[`ScriptedModel`](#scriptedmodel)
