# 0022. The log is stored in a database, never a message broker

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`scaling.md`.

## Context

The way readers use the log looks like Kafka. The log is append-only, `seq` works like
an offset, checkpoints work like consumer offsets, and readers catch up and then follow
live. A broker such as Kafka looks like a natural place to store it. The storage needs
are the opposite of a broker's, though:

- Whorl has one stream per conversation and one per run. That means millions of small
  streams, most of them idle. Kafka wants thousands of large partitions.
- Each stream has its own epoch, checked in the same transaction as each append, so only
  one writer can write to it. Brokers have nothing at this size.
- A reader asks for any position of any stream on demand, which is a point query.
- Deleting one conversation removes its streams once every reader is past them. Kafka
  retention drops whole chunks of a partition by age or size.

## Decision

Whorl stores the log in a database behind the `StorageDriver` interface. The SQLite and
Postgres drivers are built. A driver qualifies by passing the conformance kit, including
its crash tests and its test of a second writer taking over. Every stream key carries the tenant id,
so a driver can send each tenant to its own database without reading a record.

## Consequences

- Stores that fit are databases: Postgres, DynamoDB (stream key as partition key, `seq`
  as sort key, a conditional write as the epoch check), EventStoreDB, FoundationDB.
- A driver that splits tenants across databases can be a thin router over several
  drivers that each pass the kit. The rest of Whorl never knows.
- Each new driver is its own project, with its own dependency and test setup.

## Options rejected

- **A broker as the log's storage.** It matches how readers consume the log, and breaks
  the single writer, point reads, and per-conversation deletion.
