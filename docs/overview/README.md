# Overview slides

Slide 01 shows the whole system. Slides 02 to 08 show one component each.

Each slide uses one picture. The log is a chain of events, older at the left and newer at
the right. Each component keeps its number and its color on all slides. The handbook has
the details (`docs/manual/handbook/`).

## 01 Overview

The log is the chain in the center. Clients pass the gate of roles and access. The other
components are around the chain.

![01 Overview: the system at a glance](01-overview.svg)

## 02 Log

The chain of events, with links from later events to earlier events. One event is
magnified to show its fields. Three callouts: the ways to append, the order and the limits.

![02 Log: one ordered record of all events](02-log.svg)

## 03 Contracts and validation

The four steps of a contract registration. Then each append goes through the validator
like a checkpoint. A valid event goes to the log. For each other event, the caller gets an
error.

![03 Contracts and validation: no event without a contract](03-contracts.svg)

## 04 Kernel and structure

A building: the kernel is the foundation, and it is not in the log. The first events,
the lineage and the later structure events are the floors: segments of the log. Tiles show
what the lineage creates.

![04 Kernel and structure: built from events](04-structure.svg)

## 05 Projections and reads

A fold: the triggers turn the events into ten projections. A reader reads only through
the read entry points, never from a table.

![05 Projections and reads: state derived from the log](05-projections.svg)

## 06 Consumer groups

One publication fans out into one lane for each consumer group. In each lane, one
consumer gets the queued event. The states of a queued event, and who gets the next one.

![06 Consumer groups: one consumer gets each event](06-consumer-groups.svg)

## 07 Pacer and schedules

A stopwatch that writes in the log: the pacer round, and the chain of decisions that it
appends. Two timelines: the assignment due time, and a publication schedule with a late
run.

![07 Pacer and schedules: time decides only in the live path](07-pacer.svg)

## 08 Roles and access

A vault: logins hold permission roles like keys, and the entry points are the only doors.
A matrix shows what each permission role can do.

![08 Roles and access: entry points are the only way in](08-access.svg)
