# @rrharvey/whorl-conformance

The kit that qualifies a storage driver.

The framework's correctness rests on the driver telling the truth about
durability and about epochs. This suite is how a driver earns that trust, and
the reference driver passes the same one a third-party driver has to.

It is written as its own package on purpose. The implementation plan asks for
the kit to be a separate track from any driver, so it takes a factory and
knows nothing else.

There are two suites. `runDriverConformance` is the contract, case by case.
`runCrashConformance` kills a child process partway through writing and
checks what survived, so it runs only against a driver whose storage
outlives a process.

## Interfaces

### CrashTarget

What the crash suite needs to know about a driver.

#### Properties

##### module

```ts
readonly module: string;
```

The absolute path of a module the child process imports. Its default
export takes a location and returns a driver over it.

Node runs the file directly, with no build step and no test runner, so it
must be JavaScript, or TypeScript that Node can strip, and it must import
only what Node can resolve on its own. Importing the driver package's
built `dist` satisfies both.

#### Methods

##### location()

```ts
location(): string | Promise<string>;
```

Fresh storage, named by a string the child can take on its command line:
a file path, or a schema name.

###### Returns

`string` \| `Promise`\<`string`\>

##### open()

```ts
open(location): 
  | StorageDriver
| Promise<StorageDriver>;
```

Opens a driver over `location` in this process, to inspect what the child left.

###### Parameters

###### location

`string`

###### Returns

  \| [`StorageDriver`](whorl-log.md#storagedriver)
  \| `Promise`\<[`StorageDriver`](whorl-log.md#storagedriver)\>

## Type Aliases

### DriverFactory

```ts
type DriverFactory = () => 
  | Promise<StorageDriver>
  | StorageDriver;
```

Builds a driver over storage no earlier driver in the suite has touched.

#### Returns

  \| `Promise`\<[`StorageDriver`](whorl-log.md#storagedriver)\>
  \| [`StorageDriver`](whorl-log.md#storagedriver)

## Functions

### readAll()

```ts
function readAll(
   driver, 
   stream, 
   batchSize?
): Promise<LogRecord[]>;
```

Reads a whole stream by looping until a short batch comes back.

#### Parameters

##### driver

[`StorageDriver`](whorl-log.md#storagedriver)

##### stream

[`StreamId`](whorl-log.md#streamid)

##### batchSize?

`number` = `2`

#### Returns

`Promise`\<[`LogRecord`](whorl-log.md#logrecord)[]\>

***

### runCrashConformance()

```ts
function runCrashConformance(name, target): void;
```

Registers the crash suite. Call it inside a test file.

The child imports built packages, the kit's own and the driver's, so the
workspace has to be built first, which `pnpm check` does before it runs
tests.

#### Parameters

##### name

`string`

##### target

[`CrashTarget`](#crashtarget)

#### Returns

`void`

***

### runDriverConformance()

```ts
function runDriverConformance(name, factory): void;
```

Registers the suite. Call it inside a test file.

#### Parameters

##### name

`string`

How the driver should be named in test output.

##### factory

[`DriverFactory`](#driverfactory)

Builds a fresh driver over storage nothing else has touched.

#### Returns

`void`
