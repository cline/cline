# BF2B DEV AI — MVP Roadmap

**Status:** Proposed implementation roadmap  
**Version:** 0.1.0  
**Target branch:** `bf2b-development`  
**Foundation:** Cline upstream fork  
**Product delivery target:** VS Code first; CLI compatibility retained for a later increment.

## 1. Product decision

The first BF2B DEV AI beta will target the VS Code extension. The existing Cline runtime, provider gateway, tool system and approval model remain the execution foundation.

The CLI remains part of the repository and must continue to build and pass its relevant checks. CLI-specific BF2B user experience is deferred until the shared core capabilities are stable.

This is a delivery-scope decision, not a claim that BF2B functionality is implemented.

## 2. MVP outcome

A developer should be able to open an existing workspace, obtain a bounded read-only project overview, ask for a multi-step change plan, review that plan, explicitly approve execution, and inspect the actual changes and validation results.

The MVP must preserve user control and existing Cline compatibility. It must not claim autonomous correctness or bypass existing tool permissions.

## 3. MVP feature order

### Gate 0 — Reproducible baseline (blocking)

Before application source changes:

- Confirm Node.js and Bun versions against repository requirements.
- Install dependencies with the frozen lockfile.
- Run root type checks and lint.
- Build SDK packages and CLI.
- Compile the VS Code extension, including its generated protobuf prerequisites.
- Run a documented, feasible unit-test subset.
- Record exact commands, exit codes, duration and failures.
- Expand CI only with commands confirmed to be suitable and stable in the GitHub Actions environment.

**Exit criteria:** results are recorded; pre-existing failures are distinguished from future BF2B regressions. A green workflow is not sufficient unless it actually runs the required checks.

### Increment 1 — Compatibility-safe BF2B identity

- Inventory extension metadata, commands, views, settings, webview labels, assets and CLI identity.
- Decide publisher/package identity before changing publish-facing metadata.
- Keep Cline command/config compatibility where practical and document migrations.
- Preserve Apache-2.0 license, NOTICE, copyright and third-party attributions.
- Clearly identify BF2B DEV AI as an independent fork.

**Exit criteria:** identity and compatibility tests pass; no blind global replacement; no marketplace publication.

### Increment 2 — Read-only project inventory

- Resolve the authorized VS Code workspace through supported host APIs.
- Detect languages, frameworks, package managers, manifests and likely entry points.
- Respect ignore files and explicit exclusions.
- Exclude generated, binary, dependency-cache and sensitive files by default.
- Bound file count and processing time; support cancellation.
- Do not modify files or traverse symlinks outside the workspace by default.

**Exit criteria:** deterministic fixture tests cover ignored files, empty/mixed/large workspaces, cancellation and path boundaries.

### Increment 3 — Structured planning

- Convert a user goal and bounded project context into a structured proposed plan.
- Include small tasks, dependencies, affected paths, assumptions and acceptance criteria.
- Validate schemas, duplicate IDs, missing dependencies and cycles.
- Keep planning read-only: no shell commands, file edits or tool dispatch during plan generation.
- Allow review, revision, rejection and approval.

**Exit criteria:** invalid plans are rejected; tests prove planning cannot execute tools.

### Increment 4 — Controlled execution and evidence

- Dispatch only approved tasks through the existing Cline runtime.
- Preserve existing tool approval prompts and permission checks.
- Track task state, cancellation and partial completion.
- Present changed paths and reviewable diffs.
- Run only repository-discovered validation commands through existing approved tool flows.
- Report actual exit codes; never infer success from model text.

**Exit criteria:** integration tests prove approval gates cannot be bypassed and task state matches actual tool outcomes.

### Increment 5 — Workspace-scoped memory

- Start with optional architecture notes, explicit decisions, approved conventions, task summaries and known issues.
- Reuse existing core persistence where suitable.
- Provide inspect, edit, export and delete controls.
- Enforce workspace isolation and schema validation.
- Exclude credentials and unnecessary source dumps.
- Define retention and migration behavior before enabling by default.

**Exit criteria:** isolation, deletion, export, migration and secret-redaction tests pass.

### Increment 6 — Quality workflow

- Coordinate typecheck, lint, unit tests, builds and editor diagnostics.
- Discover commands from project scripts/configuration.
- Preserve terminal approval controls.
- Capture exit status, duration, concise diagnostics and cancellation.
- Bound retries and require review for proposed fixes.

**Exit criteria:** success, failure, timeout and cancellation are tested; reports reflect real process outcomes.

## 4. Explicitly deferred

- A second or replacement agent execution engine.
- Unrestricted autonomous terminal, filesystem or network access.
- Mandatory PostgreSQL, vector database or hosted BF2B service.
- Automatic upload of complete repositories.
- Silent provider switching that changes cost, privacy or capability.
- Team-shared memory and collaboration.
- CLI-specific BF2B workflows until shared services are stable.
- Marketplace publication, public release and production deployment.

## 5. Engineering constraints

1. All BF2B implementation work stays on `bf2b-development`; do not commit to `main`.
2. Preserve upstream license and attribution files.
3. Prefer additive changes and existing Cline APIs over parallel abstractions.
4. Inspect the current source and tests before relying on an API inferred from the static audit.
5. Do not add dependencies without a documented need, license review and maintenance assessment.
6. Do not weaken approvals, workspace boundaries or secret handling.
7. Keep changes small, reviewable and covered by focused tests.
8. Do not publish, release or deploy without explicit owner approval.

## 6. Current evidence and limitations

- The BF2B Development CI workflow has completed one successful run on commit `7bda1c8`.
- That workflow currently runs dependency installation, SDK build, CLI build, root type checks and root lint.
- The repository declares additional VS Code compile and test scripts; they are not yet part of the BF2B workflow.
- The successful CI run does not establish that all unit/integration tests, VS Code packaging, security checks or runtime behavior pass.
- The repository audit remains static; no local VS Code environment or local working tree has been inspected by this process.

## 7. Immediate next engineering action

Complete Gate 0 by reviewing the exact GitHub Actions run logs and then adding the VS Code compile/test checks in a staged, resource-aware way. Do not begin BF2B application feature implementation until the baseline evidence is adequate.
