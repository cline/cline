# BF2B DEV AI — Target Architecture

Status: Partially implemented in the VS Code host. Source modules exist for project analysis, planning, TDD/coverage, repair validation, inspection, and project memory. Remaining gaps: the approved-plan execution start path is unwired; CLI, hub, and desktop have no BF2B surface; official tests were not run in this environment.
Branch: `bf2b-development`
Foundation: Cline upstream fork
Related audit: [docs/AUDIT-BF2B.md](./AUDIT-BF2B.md)

## 1. Architecture principles

1. Preserve the upstream Cline agent runtime and SDK boundaries.
2. Add BF2B capabilities through narrow, testable services and existing extension points.
3. Keep execution, provider transport, persistence and VS Code presentation separated.
4. Make project intelligence read-only by default.
5. Require explicit approval for consequential file, terminal, network and destructive actions.
6. Keep all memory workspace-scoped, inspectable, exportable and deletable.
7. Avoid making a cloud service, PostgreSQL or a particular model provider mandatory.
8. Prefer additive changes and maintain a clear upstream merge path.

## 2. Logical architecture

```mermaid
flowchart TB
  User["Developer"]
  Host["VS Code Host / CLI Host"]
  UI["BF2B Experience"]
  Core["Cline Core — stateful orchestration"]
  Plan["BF2B Planning Service"]
  Project["BF2B Project Intelligence"]
  Memory["BF2B Project Memory"]
  Quality["BF2B Quality & Diagnostics"]
  Agent["Cline Agent Runtime"]
  Tools["Existing Tool and Approval System"]
  LLM["Cline LLM Gateway / Provider Registry"]
  Providers["Cloud and Local Model Providers"]
  Workspace["Authorized Workspace"]
  Storage["Existing Core Persistence"]

  User --> Host --> UI --> Core
  Core --> Plan
  Core --> Project
  Core --> Memory
  Core --> Quality
  Core --> Agent
  Agent --> Tools
  Agent --> LLM --> Providers
  Tools --> Workspace
  Project --> Workspace
  Memory --> Storage
  Quality --> Tools
```

This diagram is a target logical view, not a claim that all BF2B services already exist.

## 3. Responsibilities and ownership

### Upstream packages to preserve

| Existing package | Ownership | BF2B approach |
|---|---|---|
| `@cline/shared` | Shared types, schemas and low-level contracts | Add only cross-layer contracts after review |
| `@cline/llms` | Provider manifests, model capabilities, gateway and handlers | Use existing registries for provider extensions |
| `@cline/agents` | Stateless agent execution, tool lifecycle and runtime events | Keep as execution engine; extend via supported hooks/config |
| `@cline/core` | Stateful sessions, orchestration, runtime host and persistence | Host BF2B planning/memory/project services here when host-neutral |
| `apps/vscode` | VS Code extension, webview, editor and workspace integration | BF2B branding, UI, settings and approvals |
| `apps/cli` | CLI host | Reuse core services where supported |

### Proposed BF2B service boundaries

Initial implementation should prefer modules within existing package boundaries. New workspace packages are justified only if code ownership and dependency direction require them.

| Proposed service | Initial owner | Responsibility |
|---|---|---|
| Project Intelligence | Core service, with host filesystem adapter | Workspace inventory, technology detection, symbols/dependency map, impact analysis |
| Planner | Core service | Convert requests into validated task plans and acceptance criteria |
| Project Memory | Core persistence/service layer | Workspace-scoped decisions, summaries and task knowledge |
| Quality Orchestrator | Core service | Coordinate existing diagnostics, tests, lint and build commands |
| Provider UX | VS Code settings/UI over LLM contracts | Model selection, capability display and provider diagnostics |
| Security Policy | Existing tool approval/security boundaries | Central policy decisions without weakening upstream controls |

## 4. Dependency rules

Allowed dependency direction:

```
apps/vscode ─┐
             ├──> @cline/core ───> @cline/agents
apps/cli ────┘          │                │
                        ├──> @cline/llms <┘
                        │
                        └──> @cline/shared

@cline/agents ─────────────> @cline/shared
@cline/llms ────────────────> @cline/shared
```

Rules:
- Shared contracts must not import application UI or VS Code modules.
- Agent runtime must not own durable project memory or VS Code-specific APIs.
- Provider adapters must not contain planning or workspace business logic.
- Core services must depend on interfaces/adapters, not concrete webview components.
- UI must call supported core/host APIs; it must not bypass tool approval mechanisms.

## 5. Proposed contracts (illustrative, not yet implemented)

The following interfaces describe intended boundaries. Before implementation, map them to existing shared types, runtime host capabilities and storage APIs. Do not add duplicate abstractions if equivalent contracts already exist.

```ts
export type ProjectTaskStatus =
  | "pending"
  | "ready"
  | "running"
  | "review"
  | "completed"
  | "failed"
  | "cancelled";

export interface ProjectTask {
  id: string;
  title: string;
  description: string;
  status: ProjectTaskStatus;
  dependsOn: string[];
  acceptanceCriteria: string[];
  affectedPaths: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ProjectPlan {
  id: string;
  workspaceId: string;
  goal: string;
  tasks: ProjectTask[];
  createdAt: number;
}

export interface ProjectIndexSummary {
  workspaceId: string;
  indexedAt: number;
  detectedLanguages: string[];
  detectedFrameworks: string[];
  entryPoints: string[];
  dependencyFiles: string[];
  indexedFileCount: number;
  skippedFileCount: number;
}

export interface ProjectMemoryRecord {
  id: string;
  workspaceId: string;
  category:
    | "architecture"
    | "decision"
    | "convention"
    | "task-summary"
    | "known-issue";
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export interface QualityCheckResult {
  id: string;
  kind: "typecheck" | "test" | "lint" | "build" | "diagnostic";
  status: "passed" | "failed" | "cancelled" | "not-run";
  summary: string;
  details?: string;
}
```

Contract requirements:
- Validate all persisted and externally supplied data at runtime.
- Never store secrets, raw credentials or unnecessary source-code dumps in memory.
- Enforce workspace ownership at every read/write boundary.
- Add schema versioning and migration tests before persistence ships.
- Avoid using model-generated IDs as authorization tokens.

## 6. Project intelligence design

Pipeline:
1. Resolve the authorized workspace root.
2. Read ignore rules and exclude generated, binary and sensitive paths.
3. Enumerate files with cancellation and resource limits.
4. Detect languages/frameworks from manifests and known config files.
5. Reuse language-server or existing symbol/index capabilities where available.
6. Build a bounded dependency and entry-point summary.
7. Store only derived metadata needed for navigation and planning.
8. Refresh incrementally when files change.

Safety:
- Read-only by default.
- Do not follow symlinks outside the workspace without explicit policy.
- Do not upload indexed content to a provider without the existing user-controlled context policy.
- Redact secrets and exclude credential files.
- Respect ignore files and user exclusions.

## 7. Planning and execution design

Planning is separate from execution.

1. Receive user goal.
2. Gather bounded project context.
3. Generate a structured plan.
4. Validate task IDs, dependencies and acceptance criteria.
5. Present the plan and risk summary.
6. Wait for user approval where required.
7. Dispatch approved work through the existing Cline agent/runtime.
8. Track progress using existing task/session events.
9. Run validation and present diffs/results.
10. Mark completion only when acceptance checks have actually passed.

The planner must not execute shell commands or edit files directly. Those actions remain in the existing tool system and its approval controls.

## 8. Memory design

Memory is optional and project-scoped.

Initial categories:
- Architecture summaries.
- Explicit technical decisions.
- User-approved project conventions.
- Completed task summaries.
- Known issues.

Required controls:
- Inspect, edit, export and delete memory.
- Clear all memory for a workspace.
- Retention policy and schema version.
- No cross-workspace retrieval.
- No secrets or credentials.
- Retrieval must expose provenance and timestamp.
- Treat retrieved memory as untrusted context, not executable instructions.

Use the existing persistence system first. Evaluate PostgreSQL/pgvector only for a later, explicitly optional remote-sync feature.

## 9. Provider architecture

- Preserve upstream provider IDs, manifests and model capability contracts.
- Add providers through the existing provider/handler registries where suitable.
- Keep provider credentials in secure host storage.
- Expose capability differences to the planner (tool calling, context limits, image input, streaming).
- Implement bounded retry and clear error classification.
- Never silently switch providers if doing so changes data-sharing, privacy, cost or model capability; ask the user first.
- Do not promise provider availability or free usage.

## 10. Security and trust boundaries

Threat model includes malicious repository instructions, prompt injection in files/web pages, path traversal, unsafe shell commands, secret leakage, cross-workspace memory access and malicious tool/MCP responses.

Controls:
- Preserve existing Cline approvals and permission checks.
- Apply least privilege and workspace boundaries.
- Require confirmation for destructive or externally consequential operations.
- Treat repository content, terminal output, MCP responses and retrieved memory as untrusted data.
- Never let content from a project file change agent policy or bypass approval.
- Redact secrets from logs and telemetry.
- Make network access explicit and provider-specific.
- Add adversarial tests before release.

## 11. Observability and quality

Every BF2B workflow should report:
- Task/session ID.
- Planned steps and current state.
- Tool actions and approval decisions.
- Provider errors and retry counts without credential values.
- Validation commands and actual exit status.
- Changed file list and diff summary.
- Cancellation and recovery state.

Quality gates:
- Typecheck.
- Lint.
- Unit tests for new services.
- Integration tests across core/runtime boundaries.
- VS Code extension tests for UI/host features.
- Regression tests for upstream agent/provider/tool behavior.
- Security tests for workspace isolation and approvals.

## 12. Branding and compatibility

Branding is a coordinated product migration, not a global string replacement.

Inventory and plan changes for:
- Extension display name and package identity.
- Commands, views, menus and activity bar contributions.
- Configuration namespaces and settings migrations.
- Webview titles/assets.
- CLI command identity.
- Documentation and issue templates.
- Marketplace publisher/package identifiers.
- Telemetry identifiers and opt-out behavior.

Preserve license, NOTICE, copyright and third-party attributions. Clearly identify the product as an independent fork and avoid implying endorsement by Cline.

## 13. Implementation sequence and exit criteria

| Phase | Work | Exit criteria |
|---|---|---|
| 0 | Local baseline | Install, typecheck, tests and builds recorded |
| 1 | Branch and contribution workflow | Upstream remote, BF2B branch and repeatable sync documented |
| 2 | Product identity | Commands/settings/views tested; migrations documented |
| 3 | Project intelligence | Read-only index, ignore handling, cancellation and isolation tests |
| 4 | Planner | Validated plans, dependency checks, approval and cancellation tests |
| 5 | Memory | Workspace isolation, inspect/edit/export/delete and migration tests |
| 6 | Provider UX | Existing providers preserved; configuration and capability tests |
| 7 | Quality orchestration | Real test/build results, bounded retries and reviewable fixes |
| 8 | Beta hardening | Regression, security, packaging and documentation complete |

No phase is complete solely because code was generated. It is complete only after its defined checks have run and results are recorded.

## 14. Decisions requiring review before implementation

1. Which BF2B features belong in core versus a separate package?
2. Which existing project indexing and language-server capabilities can be reused?
3. What memory should be on by default, and what retention period should apply?
4. Which operations always require explicit approval?
5. Should CLI and VS Code share all BF2B features in the first release, or should the beta target VS Code first?

## 15. Current limitations

VS Code host modules for project analysis, planning, TDD/coverage, repair validation, inspection, and project memory are present in source. Remaining gaps: the approved-plan execution start path is unwired; CLI, hub, and desktop have no BF2B surface; official tests were not run in this environment. Interfaces in this document remain a target design and must be reconciled with actual types. No performance benchmark or security certification is implied.
