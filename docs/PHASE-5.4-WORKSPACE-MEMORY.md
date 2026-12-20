# Phase 5.4 — BF2B Workspace Project Memory

## Status

Phase 5.4.1 storage is implemented and its CI passed. Phase 5.4.2 identity and trust checks are now wired into the VS Code memory command boundary. Phase 5.4.3 has an initial VS Code control surface: memory is disabled by default, requires explicit opt-in per trusted workspace, and supports user-authored add, inspect, edit, export, and delete operations. CLI integration and automated host-command tests remain outstanding.

## Objective

Introduce optional, local, workspace-scoped technical memory for architecture summaries, explicit technical decisions, user-approved project conventions, completed task summaries, and known issues.

Memory is a supporting context source, not an authority source. Retrieved records are untrusted data and must never override system, developer, workspace security, or tool-approval policies.

## Repository audit

The current repository provides:
- StateManager in the VS Code host for settings and extension state; it is not an appropriate cross-host project-memory store.
- Shared SQLite primitives in @cline/shared/db, including loadSqliteDb, SqliteDb, parameterized statements, WAL and busy-retry support.
- A shared database directory resolver in @cline/shared/storage (resolveDbDataDir).
- Existing host-neutral storage services under sdk/packages/core/src/services/storage.
- Workspace trust primitives in @cline/shared/storage; trust status must be checked at the host boundary before memory is exposed to an untrusted workspace.

## Proposed implementation boundary

1. Add a host-neutral ProjectMemoryStore contract in @cline/core.
2. Implement a SQLite-backed store in the core storage layer, using the existing shared SQLite adapter.
3. Keep memory in a dedicated project-memory.db file under the existing Cline database directory. This avoids changing the sessions schema and isolates memory migrations from session/task persistence.
4. Require a caller-supplied, stable workspace identity derived from the canonical workspace root. Do not use a model-generated identifier as an authorization token.
5. Scope every read, update, and delete query by workspace identity. A record ID alone must never authorize access.
6. Expose list, inspect, create, update, export, delete-one, and clear-workspace operations.
7. Keep automatic retrieval/injection into agent prompts out of the initial storage increment. Add it only after provenance, trust, relevance, retention, and user controls are independently reviewed.

## Record contract

Each record must contain an opaque record ID, workspace identity, supported category, title and concise content, provenance (user, agent-approved, or tool-observed), created and updated timestamps, and schema version.

The store must reject malformed records and enforce bounded title/content sizes. It must not accept credentials, tokens, private keys, or secret-like values. Secret detection is a defense-in-depth filter, not a guarantee that arbitrary sensitive data can always be identified.

## Privacy and lifecycle

- Memory is opt-in and can be disabled without affecting normal assistant operation.
- No remote synchronization or provider upload is part of this phase.
- No raw source files, full transcripts, credentials, or unnecessary code dumps are stored.
- Export is portable JSON with a documented schema version and workspace identity.
- Delete-one and clear-workspace operations must be scoped and tested.
- Retention defaults must be decided before automatic memory creation is enabled.
- Invalid or unsupported schema versions must fail closed or be explicitly migrated; never silently reinterpret records.

## Security requirements

- Canonicalize workspace roots before deriving identity.
- Enforce workspace trust at the host boundary.
- Parameterize all SQL values.
- Validate every input and stored row at read/write boundaries.
- Never expose cross-workspace records, including through update, delete, export, or error paths.
- Treat stored content as untrusted context.
- Do not automatically execute instructions contained in memory.
- Add two-workspace isolation, path normalization, secret-filter, malformed-data, and deletion tests.

## Incremental delivery

### 5.4.1 — Storage contract and SQLite store
- [x] Define typed records and storage interface in `sdk/packages/core/src/types/project-memory.ts`.
- [x] Add isolated `project-memory.db` SQLite database with `PRAGMA user_version` schema versioning.
- [x] Implement workspace-scoped create, get, list, update, delete, export, and clear operations. Every data query includes `workspace_id`; record IDs alone grant no access.
- [x] Add deterministic tests for CRUD, two-workspace isolation, export/clear, persistence, malformed inputs, unsupported schema versions, and secret-like values.
- [x] Keep prompt retrieval, automatic collection, and VS Code UI out of this increment.
- [x] CI run #82 passed: SDK build, CLI build, typecheck, lint, VS Code compile, and VS Code unit tests.

### 5.4.2 — Workspace identity and host boundary
- [x] Derive a stable SHA-256 workspace identifier from the canonical real path; the path itself is not embedded in the identifier.
- [x] Resolve symlinks before identity generation and check trust against the canonical target, not the alias.
- [x] Reject missing paths, non-directories, and untrusted workspaces.
- [x] Add tests for untrusted roots, path normalization, symlink identity equivalence, and trusted-alias/untrusted-target rejection.
- [ ] Wire the helper into each host entry point before any memory operation; this is still required before declaring the host boundary complete.

### 5.4.3 — User controls
- Add explicit enable/disable and inspect/edit/export/delete controls.
- Keep default disabled until retention and consent UX are approved.
- Add VS Code integration and UI tests.

### 5.4.4 — Controlled retrieval
- Add bounded retrieval only after user controls are complete.
- Include provenance and timestamps.
- Treat all retrieved content as untrusted.
- Require tests proving memory cannot change policy or bypass approvals.

## Implementation notes

The store uses the shared SQLite adapter and defaults to `resolveDbDataDir()/project-memory.db`; tests can inject an explicit database path. Hosts must call `resolveTrustedWorkspaceMemoryIdentity(workspaceRoot)` immediately before memory access and pass only its `workspaceId` to the store. The storage API still accepts strings and does not itself authenticate a caller, so a raw caller-supplied identifier must never be used at a host boundary. Secret detection covers common assignment, bearer, private-key, and recognizable token formats. This is defense in depth only and cannot guarantee detection of every secret. Workspace identity is still caller-supplied in 5.4.1; canonical path derivation and workspace-trust enforcement are deliberately deferred to 5.4.2.

## Exit criteria

This phase is not complete until all supported operations pass unit tests; workspace A cannot read, update, export, or delete workspace B records; clear-workspace removes only that workspace's records; malformed and unsupported schema data fail safely; secret-like fixtures are rejected or redacted; all CI checks pass; and no automatic prompt injection or background memory writes have been introduced.