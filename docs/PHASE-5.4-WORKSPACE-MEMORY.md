# Phase 5.4 — BF2B Workspace Project Memory

## Current status

- **5.4.1 — Storage contract and SQLite store:** implemented; CI #82 passed.
- **5.4.2 — Workspace identity and trust:** canonical-path identity and trust checks implemented; VS Code command boundary now calls the helper before every memory operation. CI #91 passed for the identity/trust increment.
- **5.4.3 — User controls:** implemented and verified. Dedicated host-command tests cover opt-in, trust rejection, disabled-by-default behavior, explicit user-authored creation, edit/delete/export, cancellation, multi-root selection, empty workspace handling, and disposal. CI #110 passed all 11 steps, including VS Code compilation and unit tests. Final source/metadata review completed; no manual interactive VS Code session was available, so that remains an environment-level validation item.
- **5.4.4 — Controlled retrieval:** deterministic selector implemented in `sdk/packages/core/src/services/storage/project-memory-retrieval.ts` and validated by CI #120 (all 11 workflow steps passed). It filters by workspace identity, ranks lexical title/content/category matches, applies hard record/character budgets (maximum 20 records, 12,000 characters, and 500 candidate records), preserves provenance/timestamps, returns copies, and does not write to storage or call a model. Eight dedicated unit tests cover isolation, ranking, empty/irrelevant queries, budgets and immutability, deterministic recency, invalid limits, compound category tokenization, and candidate-list bounds. Prompt integration and explicit-consent gating are intentionally not implemented yet.

## Objective

Introduce optional, local, workspace-scoped technical memory for architecture summaries, explicit technical decisions, user-approved project conventions, completed task summaries, and known issues.

Memory is supporting context, never an authority source. Retrieved records are untrusted data and must not override system, developer, workspace-security, or tool-approval policies.

## Architecture and boundaries

- Host-neutral types and SQLite persistence live in `@cline/core`.
- SQLite uses a dedicated `project-memory.db` under the shared Cline database directory; it does not modify the sessions schema.
- Workspace identity is derived from the canonical real path (SHA-256); the raw path is not embedded in the identifier.
- The VS Code adapter lives at `apps/vscode/src/hosts/vscode/ProjectMemoryCommands.ts`. VS Code UI APIs stay in this host layer.
- Consent state is stored through the shared `ClineMemento` abstraction supplied by `storageContext.globalState`, not by direct access from the core layer.
- The host adapter calls `resolveTrustedWorkspaceMemoryIdentity(workspaceRoot)` before memory operations and passes only the resulting `workspaceId` to the store.
- Memory is disabled by default and enabled explicitly per trusted workspace.
- The current VS Code surface supports add, inspect, edit, delete, export, enable and disable. Disabling retains existing records.
- There is no automatic collection, prompt injection, remote synchronization, or CLI/JetBrains UI integration in this increment. The 5.4.4 selector is a pure, opt-in caller-invoked function; it is not yet connected to the agent prompt.

## Record contract

Each record contains an opaque record ID, workspace identity, supported category, title, concise content, provenance (`user`, `agent-approved`, or `tool-observed`), creation/update timestamps, and schema version.

The store validates records and bounds title/content sizes. It rejects common credential, token, private-key, and secret-like patterns. Secret detection is defense in depth, not a guarantee that arbitrary sensitive data can always be identified.

## Privacy and lifecycle

- Memory is opt-in and can be disabled without affecting normal assistant operation.
- No remote synchronization or provider upload is part of this phase.
- No raw source files, full transcripts, credentials, or unnecessary code dumps are stored.
- Export is portable JSON with a documented schema version and workspace identity.
- Delete-one and clear-workspace operations are workspace-scoped.
- Retention defaults must be decided before automatic memory creation is enabled.
- Invalid or unsupported schema versions must fail closed or be explicitly migrated; never silently reinterpret records.

## Security requirements

- Canonicalize workspace roots before deriving identity.
- Enforce workspace trust at the host boundary before each operation.
- Parameterize all SQL values.
- Validate inputs and stored rows at read/write boundaries.
- Never expose cross-workspace records through read, update, delete, export, clear, or error paths.
- Treat stored content as untrusted context.
- Never execute instructions contained in memory.
- Test two-workspace isolation, path normalization, secret filtering, malformed data, and scoped deletion.

## Incremental delivery

### 5.4.1 — Storage contract and SQLite store

- [x] Define typed records and storage interface in `sdk/packages/core/src/types/project-memory.ts`.
- [x] Add isolated `project-memory.db` with `PRAGMA user_version` schema versioning.
- [x] Implement workspace-scoped create, get, list, update, delete, export, and clear operations.
- [x] Add deterministic tests for CRUD, two-workspace isolation, export/clear, persistence, malformed inputs, unsupported schema versions, and secret-like values.
- [x] CI #82 passed.

### 5.4.2 — Workspace identity and host boundary

- [x] Derive a stable SHA-256 workspace identifier from the canonical real path.
- [x] Resolve symlinks before identity generation and check trust against the canonical target.
- [x] Reject missing paths, non-directories, and untrusted workspaces.
- [x] Add tests for untrusted roots, path normalization, symlink identity equivalence, and trusted-alias/untrusted-target rejection.
- [x] Wire the trust/identity helper into the VS Code memory command boundary.
- [ ] Assess and implement equivalent host entry points only when those hosts expose a supported memory UI/API.

### 5.4.3 — User controls

- [x] Add explicit enable/disable, inspect, add, edit, export, and delete controls in VS Code.
- [x] Keep memory disabled by default and require explicit per-workspace opt-in.
- [x] Use shared storage abstraction for consent state.
- [x] Register the command in the VS Code extension and command registry.
- [x] Add dedicated host-command tests for explicit opt-in, untrusted-workspace rejection, disabled-by-default behavior, user-authored record creation, and store disposal.
- [x] Cover edit/delete/export and cancellation paths with automated tests.
- [x] Cover multi-root workspace selection and empty-workspace handling with automated tests.
- [x] Review command registration, package metadata, host-layer placement, workspace trust boundary, scoped store calls, and export destination flow.
- [x] Align this phase document with the implementation and CI #110 status.
- [ ] Run an interactive VS Code UX check in a local desktop session.

### 5.4.4 — Controlled retrieval

- [x] Start after 5.4.3 automated validation (CI #110).
- [x] Add deterministic lexical selection with workspace-ID filtering and title-weighted ranking.
- [x] Apply configurable record/character budgets with hard upper bounds; return copies and preserve provenance/timestamps.
- [x] Add tests for cross-workspace exclusion, relevance ranking, empty/irrelevant queries, budgets, immutability, deterministic recency tie-break, invalid limits, compound category tokenization, and candidate-list bounds.
- [x] Validate the selector increment with CI #120 (11/11 workflow steps successful).
- [ ] Add an explicit host consent gate before any agent-context retrieval.
- [ ] Define a safe untrusted-data envelope and prove retrieved content cannot change policy or bypass approvals.
- [ ] Integrate retrieval at a single audited prompt/context boundary only after the preceding security tests pass.
- [ ] Verify disabled-by-default behavior and ensure no background writes or auto-collection.

## Implementation notes

The store defaults to `resolveDbDataDir()/project-memory.db`; tests can inject an explicit database path. Its API accepts workspace identity strings and does not authenticate callers. Therefore, a raw caller-supplied identifier must never be used at a host boundary. The VS Code command adapter resolves trust and canonical identity immediately before the operations and uses the resulting `workspaceId`.

The current UI writes only user-authored records with provenance `user`. It does not create agent-approved or tool-observed records. CI #110 confirms SDK/CLI build, typecheck, lint, VS Code compilation, and the VS Code unit-test job. The dedicated Vitest suite covers opt-in, trust rejection, disabled-by-default behavior, user-authored creation, edit/delete/export, cancellation, multi-root selection, empty workspace handling, and disposal. CI #120 validates the Phase 5.4.4 retrieval selector and its eight dedicated tests. Interactive UX verification still requires a local VS Code desktop session.

## Exit criteria

Phase 5.4 is complete only when supported host operations pass automated tests; workspace A cannot read, update, export, or delete workspace B records; clear-workspace affects only its own records; malformed and unsupported schema data fail safely; secret-like fixtures are rejected; all CI checks pass; and no automatic prompt injection or background memory writes have been introduced.
