# ADR 0004: Completeness at state changes; the platform database is the system of record

Status: Accepted (2026-12-08)

## Context

Delivery data arrives in pieces. A typical import carries identity and a few design values; other values arrive later from submittals, installation or testing. A rule that every required attribute is present on every write makes such partial data impossible to store, so users keep it in spreadsheets until it is complete, which defeats the platform.

Collaboration sites (SharePoint) can hold lists as well as files. Lists have view thresholds, weak relational integrity and no row-level tenant isolation, and records spread across sites cannot be queried or audited as one store.

## Decision

1. Writes validate attribute **shape** only: known keys, data types, ranges, patterns, allowed options and units. A missing value is accepted.
2. **Completeness** is checked when a record changes state. Attributes declare `isRequired` (every state) or `requiredWhen` (conditions, usually on the state being entered). Relationship rules declare `minTargets`, optionally with `requiredWhen`. A workflow transition with a `complete` guard is refused while anything is missing, and the refusal lists what is missing.
3. **PostgreSQL is the system of record** for projects, records, relationships, workflow history and audit. SharePoint holds documents and issued record files (libraries with metadata) and is provisioned from configuration. Registers are platform views, not SharePoint lists.
4. A business's real configuration pack lives in a separate private repository and is loaded at runtime. This repository holds only the engine and synthetic demo packs.

## Consequences

* The database function `core.missing_required_attributes` reports unconditional gaps; conditional requirements need the record's context and are evaluated by the configuration engine.
* Every workflow that should stop incomplete records must say so with a `complete` guard. Pack validation does not force one.
* SharePoint provisioning creates sites, libraries, groups and pages only.
