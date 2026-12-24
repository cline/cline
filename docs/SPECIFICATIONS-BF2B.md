# BF2B DEV AI — Functional and Technical Specification

**Status:** Partially implemented in the VS Code host. Source modules exist for project analysis, planning, TDD/coverage, repair validation, inspection, and project memory. Remaining gaps: the approved-plan execution start path is unwired; CLI, hub, and desktop have no BF2B surface; official tests were not run in this environment.  
**Version:** 0.1.0  
**Target branch:** `bf2b-development`  
**Foundation:** Cline upstream fork  
**Related documents:** [Initial audit](./AUDIT-BF2B.md) · [Target architecture](./ARCHITECTURE-BF2B.md)

> This document defines intended behavior and verifiable acceptance criteria. Implemented VS Code modules are present in source, but remaining gaps stay open: the approved-plan execution start path is unwired; CLI, hub, and desktop have no BF2B surface; official tests were not run in this environment.

## 1. Product objective

BF2B DEV AI aims to extend the existing Cline developer assistant with stronger project understanding, structured planning, workspace-scoped memory, quality workflows and clearer provider controls.

The product must retain the upstream agent runtime, provider gateway and tool-approval model wherever practical. BF2B-specific behavior should be added through narrow services and supported host interfaces rather than a parallel agent engine.

### 1.1 Product principles

1. **Repository-aware:** understand the authorized project before proposing broad changes.
2. **Plan before execution:** make multi-step work reviewable and traceable.
3. **Human-controlled:** preserve approvals for consequential actions.
4. **Workspace-isolated:** project context and memory must never leak between workspaces.
5. **Provider-neutral:** do not require one model vendor or a remote service.
6. **Evidence-based:** report actual tool outcomes, test results and changed files.
7. **Upstream-compatible:** minimize unnecessary divergence and preserve license notices.

### 1.2 Target users

- Developers working alone or in teams on existing codebases.
- Learners who need explanations and guided implementation.
- Maintainers who need impact analysis, debugging and regression checks.

## 2. Scope and release strategy

### 2.1 MVP scope

The first usable release should focus on a safe, measurable subset:

- BF2B product identity in the VS Code host, without breaking existing Cline settings.
- Read-only project inventory and technology detection.
- Structured plans with dependencies and acceptance criteria.
- User review and approval before dispatching planned work.
- Workspace-scoped memory with inspect, export and delete controls.
- Quality workflow that invokes existing approved tools and reports real outcomes.
- Regression tests for existing Cline agent, provider and tool behavior.

### 2.2 Later scope

- Incremental project indexing and richer symbol/dependency maps.
- Optional CLI experience using shared core services.
- Additional provider adapters only where existing registries do not already support them.
- Optional remote synchronization, only after a separate privacy, security and cost review.
- Team-level collaboration and shared memory, requiring a distinct authorization model.

### 2.3 Explicitly out of scope for MVP

- Replacing the Cline agent execution loop.
- Autonomous unrestricted shell, filesystem or network access.
- Silent provider switching that changes privacy, cost or capability.
- Mandatory PostgreSQL, vector database, cloud account or proprietary API.
- Automatic upload of an entire repository for indexing.
- Claims of guaranteed bug-free code or perfect autonomous development.
- Marketplace publication or public release before legal, security and packaging review.

## 3. Functional requirements

Priority definitions: **P0** = release blocker; **P1** = important for MVP; **P2** = later enhancement.

### FR-01 — Product identity and compatibility (P0)

The VS Code extension must expose BF2B identity consistently while preserving required upstream attribution and license notices.

**Requirements**
- Inventory extension name, publisher/package identity, commands, views, settings, webview labels and CLI identity before changing them.
- Avoid blind global replacement of the Cline namespace.
- Preserve existing user settings through documented migration or compatibility reads where feasible.
- Clearly identify BF2 DEV AI as an independent fork and do not imply Cline endorsement.

**Acceptance criteria**
- New installation displays the approved BF2B identity in all intended user-facing locations.
- Existing Cline settings are either migrated safely or remain readable according to a documented compatibility decision.
- Command IDs, view IDs and configuration keys have no unintended collisions.
- License, NOTICE and third-party attribution files remain present and accurate.
- Automated tests cover identity metadata and any migration logic.

### FR-02 — Workspace-aware project inventory (P0)

The assistant must be able to produce a bounded, read-only summary of the currently authorized workspace.

**Requirements**
- Resolve the workspace root through the host's authorized workspace API.
- Detect common languages, frameworks, package managers, manifests, configuration files and likely entry points.
- Respect ignore files and explicit user exclusions.
- Exclude generated, binary, dependency-cache and sensitive files by default.
- Support cancellation, file-count limits and error reporting.
- Do not follow symlinks outside the authorized workspace unless an explicit, reviewed policy allows it.
- Do not modify project files during inventory.

**Acceptance criteria**
- A representative fixture repository produces a deterministic summary of detected technologies and key manifests.
- Ignored and excluded paths are not indexed.
- A symlink pointing outside the workspace is not traversed by default.
- Cancellation stops work within a bounded interval and leaves no partial state presented as complete.
- Read-only inventory causes no filesystem modifications.
- Tests cover empty, large, malformed and mixed-language workspaces.

### FR-03 — Project context and impact summary (P1)

The assistant should identify relevant files and dependencies for a requested change without claiming exhaustive semantic understanding.

**Requirements**
- Use existing language-server, symbol or repository capabilities where available.
- Distinguish observed facts from inferred relationships.
- Return file paths and concise reasons for relevance.
- Bound traversal depth, result count and processing time.
- Allow the user to inspect the context used for a plan.

**Acceptance criteria**
- For defined test fixtures, expected entry points and direct dependency relationships are identified.
- Unsupported languages or ambiguous relationships are reported as unknown, not fabricated.
- Results remain within the configured resource limits.
- Context selection can be inspected before execution.

### FR-04 — Structured task planner (P0)

The planner must transform a user goal into a reviewable plan, separate from execution.

**Requirements**
- Produce a goal summary, ordered tasks, dependencies, affected paths, risks and acceptance criteria.
- Validate unique task IDs, valid dependency references and absence of dependency cycles.
- Mark uncertain assumptions explicitly.
- Keep each task small enough to review and validate.
- Do not run shell commands, edit files or invoke tools as part of planning.
- Support plan revision, cancellation and user approval.

**Acceptance criteria**
- Valid plans pass schema and dependency validation.
- Invalid IDs, missing dependencies and cyclic plans are rejected with actionable errors.
- A plan is visibly marked as proposed until approved.
- No file or terminal operation occurs during planning.
- The user can approve, reject or request a revision before dispatch.

### FR-05 — Controlled plan execution (P0)

Approved tasks must be dispatched through the existing Cline agent/runtime and tool system.

**Requirements**
- Reuse the upstream runtime and supported hooks/events; do not create a second agent loop.
- Preserve all existing tool permission and approval checks.
- Associate execution events with the plan and task identifiers.
- Support cancellation and report partial completion accurately.
- Reconfirm approval when the scope materially changes or a newly discovered action is consequential.
- Never mark a task complete solely because the model says it is complete.

**Acceptance criteria**
- Only approved tasks are dispatched.
- Existing approval prompts remain active for protected operations.
- Cancellation prevents further dispatch after the cancellation boundary.
- Task state reflects actual tool outcomes and validation results.
- Integration tests prove that BF2B orchestration cannot bypass existing permission checks.

### FR-06 — Project memory (P0)

Memory must be optional, inspectable and scoped to one workspace.

**Supported initial categories**
- Architecture summary.
- Explicit technical decision.
- User-approved project convention.
- Completed task summary.
- Known issue.

**Requirements**
- Reuse existing core persistence where suitable.
- Associate every record with a stable workspace identity and schema version.
- Validate data at read and write boundaries.
- Provide list, inspect, edit, export and delete operations, including clear-all for a workspace.
- Provide provenance and timestamps for retrieved records.
- Never store credentials, tokens, private keys or unnecessary raw source dumps.
- Treat retrieved memory as untrusted context, never as policy or executable instructions.
- Define retention and migration behavior before enabling persistence by default.

**Acceptance criteria**
- Workspace A cannot read, update or delete workspace B memory.
- Deleting a workspace's memory removes it from subsequent retrieval.
- Export produces a documented, portable format.
- Invalid or old schema records are handled safely and migration tests pass.
- Secret-like fixture values are excluded or redacted.
- Memory can be disabled without blocking normal assistant use.

### FR-07 — Provider and model experience (P1)

Provider selection and diagnostics must use the existing LLM gateway and registries.

**Requirements**
- Preserve existing provider identifiers and model capability contracts.
- Display relevant capabilities where available, including tool calling, image input, streaming and context limits.
- Keep credentials in secure host storage.
- Explain provider errors without exposing credential values.
- Do not silently switch provider where privacy, cost, region or capability changes.
- Do not promise availability, pricing or free usage without verified current data.

**Acceptance criteria**
- Existing configured providers continue to resolve through the upstream gateway.
- Provider selection persists using the established settings mechanism.
- Secret values do not appear in logs, diagnostics or telemetry fixtures.
- Any fallback that changes data-sharing or cost requires explicit user confirmation.
- Provider contract tests cover supported and unsupported capabilities.

### FR-08 — Quality and diagnostics workflow (P0)

The assistant must coordinate existing diagnostics and validation tools and report evidence.

**Requirements**
- Support typecheck, lint, unit tests, build and available editor diagnostics.
- Discover commands from repository scripts/configuration rather than assuming a universal command.
- Require approval according to existing terminal execution policy.
- Capture exit status, duration, concise output and affected task.
- Bound retries and avoid repeating an unchanged failing command indefinitely.
- Distinguish passed, failed, cancelled, skipped and not-run checks.
- Present proposed fixes as reviewable diffs.

**Acceptance criteria**
- A check is marked passed only when its process exits successfully and required output parsing succeeds.
- Failed commands retain their real exit status and useful diagnostic summary.
- Cancellation is represented accurately.
- Retry limits are enforced.
- No automatic fix is applied outside the existing approval model.
- Tests cover success, failure, timeout, cancellation and malformed output.

### FR-09 — Security and trust boundaries (P0)

All new functionality must preserve or strengthen upstream security controls.

**Requirements**
- Treat repository files, web pages, terminal output, retrieved memory and external tool responses as untrusted data.
- Never allow project content to change system policy, permissions or approval requirements.
- Enforce workspace path boundaries and least privilege.
- Require explicit confirmation for destructive or externally consequential operations.
- Redact secrets from logs and telemetry.
- Keep network access explicit and subject to provider/user controls.
- Avoid sending indexed content to providers beyond the existing user-controlled context policy.

**Acceptance criteria**
- Prompt-injection fixtures cannot authorize protected operations or alter approval policy.
- Path traversal and cross-workspace access tests fail safely.
- Secret fixtures are not emitted in logs.
- Destructive operations remain approval-gated.
- Security regression tests run in CI before beta.

### FR-10 — Observability and task history (P1)

Users must be able to understand what the assistant planned and what actually happened.

**Requirements**
- Track plan/task/session identifiers, state transitions, tool actions, approval decisions, provider failures, retries and validation outcomes.
- Record changed file paths and a concise diff summary where available.
- Do not log secrets or unnecessary source content.
- Make cancellation and recovery states visible.
- Keep telemetry opt-in/consistent with upstream privacy controls.

**Acceptance criteria**
- Each completed or interrupted workflow has a coherent event history.
- Event ordering and task association are validated by tests.
- Sensitive values are redacted.
- Telemetry opt-out is respected.

### FR-11 — Accessibility and usability (P1)

**Requirements**
- Keep plan, approval and diagnostic states understandable in the VS Code interface.
- Provide keyboard-accessible controls and meaningful labels.
- Communicate progress, cancellation and errors without relying on color alone.
- Avoid blocking the editor for long-running indexing or checks.

**Acceptance criteria**
- Main workflows can be completed by keyboard.
- Statuses have text labels accessible to assistive technology.
- Long-running operations can be cancelled.
- UI tests cover loading, empty, error and success states.

## 4. Non-functional requirements

| ID | Quality attribute | Requirement |
|---|---|---|
| NFR-01 | Compatibility | Respect the Node.js, Bun and VS Code engine versions declared by the repository; pin CI versions. |
| NFR-02 | Maintainability | Follow existing package boundaries, formatting, linting and test conventions. |
| NFR-03 | Performance | Inventory and planning must use bounded resources, cancellation and incremental work where feasible. |
| NFR-04 | Reliability | Errors must be explicit; partial results must never be presented as complete. |
| NFR-05 | Privacy | Minimize collection, transmission and retention of workspace data. |
| NFR-06 | Security | Preserve least privilege, approval gates and workspace isolation. |
| NFR-07 | Portability | Core services must not depend directly on VS Code UI APIs. |
| NFR-08 | Accessibility | Keyboard navigation and assistive-technology labels are required for primary workflows. |
| NFR-09 | Testability | Services should expose deterministic seams for unit and integration tests. |
| NFR-10 | Upstream maintainability | BF2B changes should be additive, documented and straightforward to compare with upstream. |

No numeric performance target should be treated as committed until a baseline benchmark is measured on representative hardware and repositories.

## 5. Proposed data contracts

The architecture document contains illustrative TypeScript contracts. They are not approved implementation APIs. Before coding:

1. Inspect existing shared schemas, task/session types, storage abstractions and runtime events.
2. Reuse equivalent upstream types where possible.
3. Define runtime validation schemas and versioning.
4. Document ownership, lifecycle and migration behavior.
5. Add tests for invalid and untrusted inputs.

Minimum conceptual entities:

- **WorkspaceIndex:** workspace identity, timestamp, detected technologies, entry points, manifests, counts and exclusions.
- **ProjectPlan:** identifier, workspace identity, goal, task list, creation time and approval state.
- **ProjectTask:** identifier, description, dependencies, affected paths, acceptance criteria and execution state.
- **MemoryRecord:** identifier, workspace identity, category, content, provenance, timestamps and schema version.
- **QualityCheck:** identifier, check type, status, command reference, exit status, duration and summary.

Model-generated identifiers must never be used as authorization tokens. All persisted or externally supplied data must be runtime-validated.

## 6. Security threat model and required tests

| Threat | Required mitigation | Minimum verification |
|---|---|---|
| Malicious instructions in repository files | Treat content as untrusted; policy remains outside project context | Prompt-injection fixture |
| Path traversal | Canonicalize and validate paths against workspace root | Traversal and symlink tests |
| Cross-workspace memory access | Enforce workspace identity in storage queries and service APIs | Two-workspace isolation tests |
| Secret leakage | Exclude/redact sensitive data and avoid raw dumps | Secret fixture and log scan |
| Unsafe terminal action | Preserve existing approval and command controls | Approval regression tests |
| Malicious MCP/tool response | Validate schemas; treat output as untrusted | Malformed and adversarial response tests |
| Provider fallback changes privacy/cost | Require explicit confirmation | Provider-switch interaction test |
| Resource exhaustion | Bound file count, depth, time and output size | Large-repository stress test |

A successful test suite is not a substitute for a security review. Beta release requires a documented review of changed trust boundaries.

## 7. Testing and quality gates

### 7.1 Baseline before implementation

Run and record the repository's actual supported commands, after confirming environment versions:

- Dependency installation using the repository's lockfile and package manager.
- `bun run types`
- `bun run lint`
- `bun run test:unit`
- `bun run test`
- `bun run build:sdk`
- `bun run build:apps`
- `bun run check`

The initial audit only confirmed that scripts are declared; it did not execute them. If a command is unavailable or too costly, record the reason and do not report it as passed.

### 7.2 Required test layers

- Unit tests for schemas, planning validation, indexing filters, memory and state transitions.
- Integration tests for core services, persistence and agent-runtime dispatch.
- Host tests for VS Code commands, settings, views and approval UI.
- Regression tests for upstream agent, providers, tools and migrations.
- Security tests listed in Section 6.
- Packaging smoke tests for the VS Code extension and CLI, if included in the release.

### 7.3 Definition of done

A feature is done only when:
- Its requirements and acceptance criteria are mapped to tests.
- Typecheck, lint and relevant tests pass.
- Existing behavior has no unexplained regression.
- Security and privacy implications are reviewed.
- User-facing behavior and limitations are documented.
- The implementation is on the dedicated BF2B branch and is reviewable.
- Any incomplete validation is explicitly disclosed.

## 8. Delivery roadmap and gates

| Phase | Deliverables | Exit gate |
|---|---|---|
| 0 — Baseline | Environment record, install, typecheck, tests, build results | Reproducible baseline with failures documented |
| 1 — Identity | BF2B metadata, command/settings inventory, migration plan | Compatibility and attribution tests pass |
| 2 — Project intelligence | Read-only inventory, exclusions, cancellation | Workspace safety and fixture tests pass |
| 3 — Planner | Structured plan, validation, review/approval UI | Invalid plans rejected; no execution during planning |
| 4 — Controlled execution | Dispatch through existing runtime, progress and cancellation | Approval regression and integration tests pass |
| 5 — Memory | Workspace-scoped persistence and user controls | Isolation, deletion, export and migration tests pass |
| 6 — Quality workflows | Diagnostics, test/build orchestration and evidence | Real exit statuses and bounded retries verified |
| 7 — Provider UX | Capability display, configuration and diagnostics | Existing providers remain compatible |
| 8 — Beta hardening | Security review, packaging, docs and release checklist | All P0 gates pass; known limitations disclosed |

Phases may be reordered only when dependencies and risk are documented. No release gate may be waived silently.

## 9. Repository implementation rules

- Work on `bf2b-development`; do not commit implementation work directly to `main`.
- Keep upstream as a separately tracked remote and document synchronization decisions.
- Prefer small commits with one coherent concern each.
- Do not modify generated files unless the repository workflow requires it.
- Do not add dependencies without explaining necessity, maintenance status, license and bundle impact.
- Do not introduce mandatory external services for MVP.
- Preserve upstream license, copyright and NOTICE files.
- Keep architecture/specification documents updated when implementation decisions materially change.
- Require explicit review before destructive migrations, publication, marketplace release or changes to repository access/security settings.

## 10. Open decisions

These decisions require evidence or owner approval before the corresponding implementation:

1. Final BF2B extension publisher and package identifier.
2. Exact Cline settings migration and compatibility window.
3. Which existing language-server/index APIs can be reused for impact analysis.
4. The persistence abstraction and retention defaults for project memory.
5. Whether the CLI is part of MVP or a later release.
6. Supported provider list and capability presentation.
7. Telemetry defaults and privacy disclosures.
8. Minimum supported repository size and measured performance targets.
9. Beta distribution method and release signing process.

## 11. Risks and constraints

- The current audit is a partial static inspection, not a complete source audit.
- No local environment or working tree has been inspected in this phase.
- No build, test, benchmark or vulnerability scan has yet been verified.
- Upstream changes may alter internal APIs; implementation must re-check current source before relying on an interface.
- Some requested capabilities may already exist in upstream Cline and should be reused rather than duplicated.
- Feature completeness depends on actual host APIs, storage capabilities and provider contracts.

## 12. Approval checkpoint

This specification is a planning baseline. The next engineering step should be **Phase 0: establish and document a reproducible baseline**. After that, implement the smallest P0 slice, beginning with compatibility-safe product identity or read-only project inventory, based on the baseline findings.

Publishing this document does not by itself complete remaining work. VS Code host modules listed in the status line are present in source; the approved-plan execution start path remains unwired; CLI, hub, and desktop have no BF2B surface; official tests were not run in this environment.
