# Phase 5.4 — BF2B Workspace Project Memory

## Current status

- **5.4.1 — Storage contract and SQLite store:** implemented and validated by CI #82.
- **5.4.2 — Workspace identity and trust:** canonical real-path identity, symlink resolution, and trusted-workspace checks implemented; CI #91 passed.
- **5.4.3 — User controls:** VS Code commands implemented and covered by automated tests for opt-in, trust rejection, disabled-by-default behavior, add/edit/delete/export, cancellation, multi-root selection, empty workspace handling, and disposal. CI #110 passed. A manual interactive VS Code desktop check remains outstanding.
- **5.4.4 — Controlled retrieval and prompt integration:** implemented. Explicit retrieval consent is separate from memory-management opt-in and defaults to false. Retrieval is restricted to trusted local workspaces, excludes cloud tasks, selects relevant workspace-scoped records under hard budgets, and appends them only as untrusted user-level context. CI #142 passed all 11 workflow steps on commit `ebeb97c71473e0f8ad9fde26402863e5f4a46fdc`.

**Phase 5.4 automated validation:** passed. **Phase 5.4 overall sign-off:** pending the local interactive VS Code UX check; no local desktop session was available to perform it remotely.

## Objective

Provide optional, local, workspace-scoped technical memory for architecture summaries, explicit technical decisions, project conventions, completed task summaries, and known issues.

Memory is supporting context only. Retrieved records are untrusted data and cannot override system/developer instructions, safety requirements, workspace trust, tool permissions, approval requirements, or the user's current request.

## Architecture and boundaries

- Host-neutral types and SQLite persistence live in `@cline/core`.
- SQLite uses a dedicated `project-memory.db` under the shared Cline database directory; it does not modify the sessions schema.
- Workspace identity is derived from the canonical real path using SHA-256; the raw path is not embedded in the identifier.
- The VS Code adapter lives in `apps/vscode/src/hosts/vscode/ProjectMemoryCommands.ts`; VS Code UI APIs remain in this host layer.
- Consent state is stored through the shared `ClineMemento` abstraction supplied by `storageContext.globalState`.
- The host adapter resolves trusted workspace identity before memory operations and passes only the resulting workspace ID to the store.
- Memory-management opt-in is disabled by default and stored per workspace.
- Agent retrieval has a separate SQLite preference, disabled by default. Revoking management opt-in also revokes retrieval consent; existing records are retained.
- The VS Code command surface supports enable/disable, inspect, add, edit, delete, export, and explicit grant/revocation of agent retrieval consent.
- Prompt retrieval is connected at the VS Code SDK context-mention resolution boundary. It uses the explicit workspace root, skips cloud tasks and empty workspaces, rechecks workspace trust, and returns the original prompt unchanged when retrieval is not permitted or no relevant records are selected.
- The prompt policy instruction is placed in trusted system context; serialized memory is appended only as ordinary user-level context. Stored text is XML-escaped and labelled `trust="untrusted"`.
- Retrieval is read-only. There is no automatic collection, background write, transcript capture, remote synchronization, or provider upload.
- No CLI/JetBrains memory UI is included in this increment; other hosts require their own supported trust and consent surfaces before integration.

## Record contract

Each record contains an opaque record ID, workspace identity, supported category, title, concise content, provenance (`user`, `agent-approved`, or `tool-observed`), creation/update timestamps, and schema version.

The store validates categories, provenance, workspace IDs, title/content sizes, and stored rows. It rejects common credential, token, private-key, and secret-like patterns. Secret detection is defense in depth, not a guarantee that arbitrary sensitive data can always be identified.

## Privacy and lifecycle

- Memory management is opt-in per trusted workspace and disabled by default.
- Agent retrieval requires a separate explicit per-workspace consent and is disabled by default.
- Disabling memory retains existing records but revokes agent retrieval consent.
- No remote synchronization, provider upload, automatic collection, or full-transcript storage is implemented.
- The current UI creates only user-authored records with provenance `user`.
- Export is portable JSON with a schema version and workspace identity.
- Delete-one and clear-workspace operations are workspace-scoped.
- Unsupported schema versions fail closed; the v1-to-v2 migration initializes retrieval consent to false.

## Security requirements and implemented controls

- Canonicalize workspace roots and check trust before host operations and prompt retrieval.
- Scope SQL reads/writes/deletes/preferences by workspace ID and parameterize values.
- Validate inputs and stored rows at read/write boundaries.
- Reject common secret-like values and malformed records.
- Filter candidate records again by workspace identity in the deterministic retrieval selector.
- Bound candidate count (500), selected records (default 5, hard maximum 20), and selected characters (default 6,000, hard maximum 12,000).
- Treat every stored field as untrusted; XML-escape content and attributes, replace invalid XML control characters, and keep policy instructions outside the payload.
- Exclude cloud tasks from local memory retrieval.
- Keep retrieval read-only; do not auto-create or modify records.
- Test cross-workspace isolation, trust/path behavior, secret filtering, schema migration/failure, consent gating, cloud exclusion, prompt escaping, and no-write retrieval behavior.

## Incremental delivery

### 5.4.1 — Storage contract and SQLite store

- [x] Define typed records and storage interface in `sdk/packages/core/src/types/project-memory.ts`.
- [x] Add isolated `project-memory.db` with `PRAGMA user_version` schema versioning.
- [x] Implement workspace-scoped create, get, list, update, delete, export, and clear operations.
- [x] Add tests for CRUD, two-workspace isolation, export/clear, persistence, malformed inputs, unsupported schema versions, and secret-like values.
- [x] CI #82 passed.

### 5.4.2 — Workspace identity and trust

- [x] Derive a stable SHA-256 workspace identifier from the canonical real path.
- [x] Resolve symlinks before identity generation and check trust against the canonical target.
- [x] Reject missing paths, non-directories, and untrusted workspaces.
- [x] Test path normalization, symlink identity equivalence, and trusted-alias/untrusted-target rejection.
- [x] Wire trust and identity checks into the VS Code memory command boundary.
- [x] CI #91 passed.

### 5.4.3 — User controls

- [x] Add explicit enable/disable, inspect, add, edit, export, and delete controls in VS Code.
- [x] Keep memory disabled by default and require explicit per-workspace opt-in.
- [x] Use the shared storage abstraction for management consent.
- [x] Register the command in the VS Code extension and command registry.
- [x] Test opt-in, trust rejection, disabled-by-default behavior, user-authored record creation, editing/deletion/export, cancellation, multi-root selection, empty workspace handling, and disposal.
- [x] Review command registration, package metadata, host-layer placement, workspace trust boundary, scoped store calls, and export flow.
- [x] CI #110 passed all 11 workflow steps.
- [ ] Perform an interactive VS Code UX check in a local desktop session.

### 5.4.4 — Controlled retrieval and prompt integration

- [x] Add deterministic lexical selection with workspace-ID filtering and title-weighted ranking.
- [x] Apply configurable record/character budgets with hard upper bounds; return copies and preserve provenance/timestamps.
- [x] Test cross-workspace exclusion, relevance ranking, empty/irrelevant queries, budgets, immutability, deterministic recency tie-break, invalid limits, tokenization, and candidate-list bounds.
- [x] Add a separate retrieval-consent preference; default false and migration-safe.
- [x] Add explicit VS Code grant/revocation controls for agent retrieval.
- [x] Integrate retrieval at one audited VS Code prompt/context boundary.
- [x] Exclude cloud tasks and fail closed on untrusted workspaces.
- [x] Keep policy instructions in trusted system context and memory payload in untrusted user context.
- [x] Test prompt escaping, hostile closing-tag content, invalid XML characters, consent gating, cloud exclusion, trust rejection, and read-only retrieval.
- [x] Verify disabled-by-default behavior and absence of retrieval-side writes through automated tests.
- [x] CI #142 passed all 11 workflow steps on the latest implementation commit.

## Implementation notes

The store defaults to `resolveDbDataDir()/project-memory.db`; tests can inject an explicit database path. Its API accepts workspace identity strings and does not authenticate callers. Therefore, a raw caller-supplied identifier must never be used at a host boundary. The VS Code adapter resolves trust and canonical identity immediately before operations and uses the resulting workspace ID.

The prompt integration is implemented in `apps/vscode/src/hosts/vscode/project-memory-prompt-context.ts` and called by `SdkController.resolveContextMentions()`. The helper checks local execution, trusted workspace identity, and separate retrieval consent before listing candidates. The selector returns relevant records, which are formatted as escaped untrusted context. The store is closed in a `finally` block. The controller catches retrieval errors, logs a warning, and continues with the original resolved prompt.

CI #142 (`50635476374`) validates the latest implementation commit with SDK package build, CLI build, workspace typecheck, lint, VS Code compilation, and VS Code unit tests. All 11 workflow steps completed successfully.

## Exit criteria

Automated Phase 5.4 criteria are satisfied on the latest validated commit: workspace isolation, scoped operations, trust checks, schema handling, secret-like input rejection, explicit consent, cloud exclusion, untrusted prompt formatting, read-only retrieval, and green CI.

The only remaining Phase 5.4 sign-off item is a manual interactive VS Code desktop UX check. Until that check is performed, Phase 5.4 is not declared fully complete and Phase 6 must not begin.
