# Phase 6 — Autonomous Coding & Debugging

## Statut

- Phase 5.4 automated validation: complete; CI #142 and the documentation-head CI #143 passed.
- Manual interactive VS Code desktop UX check: deferred at the project owner's request; not claimed as passed.
- Phase 6 starts with a controlled orchestration contract. This phase does not authorize unrestricted autonomy.\n- Phase 6.1 and 6.2 validated by CI; Phase 6.3 core evidence normalization/proposal guards validated by CI run `50651590767`.
- Phase 6.4 validated on branch head `7b73f3d75cd989753fabf1fa737db86a55abbcd3` by CI run `50661114025`; build, typecheck, lint, VS Code compilation, and unit tests passed.

## Objective

Deliver incremental, traceable implementation and debugging workflows by orchestrating the existing Cline runtime, tool system, checkpoint/diff flow, and approval model. Do not introduce a parallel agent execution loop.

## Non-negotiable safety invariants

1. Every implementation run is linked to a reviewed plan and stable plan/task identifiers.
2. No task is dispatched before explicit user approval of the current plan and scope.
3. Existing tool permission checks and per-tool approval prompts remain authoritative; BF2B must not bypass or weaken them.
4. Any material scope change invalidates the prior approval and requires review again.
5. Cancellation prevents new task dispatch after the cancellation boundary; in-flight tool behavior follows the existing runtime cancellation contract.
6. Task completion is derived from actual runtime/tool/validation outcomes, never from model prose alone.
7. Partial completion, tool failure, timeout, cancellation, and validation failure are distinct states.
8. Changes remain reviewable through existing checkpoints and diffs. No automatic commit, push, merge, release, or deployment.
9. Debugging proposals must be evidence-linked, bounded, and reviewable before code changes.
10. No background writes, hidden terminal commands, or expanded filesystem/network permissions.

## Delivery increments

### 6.1 — Execution contract and state model

- Define typed plan/task execution states and legal transitions.
- Bind every execution to a plan fingerprint and approved scope.
- Reject duplicate, unknown, stale, or unapproved task dispatch requests.
- Model cancellation and partial completion explicitly.
- Add deterministic unit tests for transitions, invalid transitions, approval revocation, and cancellation boundaries.
- No agent dispatch or file modification in this increment.

### 6.2 — Approved task orchestration adapter

- Identify the narrowest supported Cline runtime entry point and lifecycle events.
- Dispatch only tasks approved in the current plan revision.
- Preserve all existing tool approval and permission checks.
- Correlate runtime/tool events with plan and task IDs.
- Add integration tests proving denied actions remain denied and unapproved tasks are never dispatched.

### 6.3 — Evidence-based debugging

- Normalize compiler, linter, test, and runtime diagnostics into evidence records.
- Keep observed facts separate from model-generated hypotheses.
- Bound diagnostic count, payload size, retry count, and analysis scope.
- Require explicit approval before applying a proposed fix.
- Test malformed diagnostics, duplicate evidence, secret redaction, and unsupported error formats.

### 6.4 — Controlled repair loop

- Support one bounded repair attempt at a time, with a fresh diff and validation result after each attempt.
- Require a current approved debugging proposal and bind the repair ledger to the same plan fingerprint.
- Enforce approved-path scope, a maximum of three attempts, explicit review after failed validation, and cancellation/stop boundaries.
- Require explicit results for configured mandatory check IDs (build, typecheck, lint, VS Code compilation, and tests by default); missing results are recorded as not-run and cannot produce success.
- Bind a non-empty, workspace-relative approved file list to the exact Cline conversation, running task, and workspace root.
- Before native Cline approval, resolve every `editor` path and every `apply_patch` change, including all files in multi-file patches and both source and destination paths for moves.
- Reject malformed, out-of-workspace, out-of-scope, and symlink-escaping edit paths before invoking native Cline approval. Native Cline approval remains mandatory after the BF2B scope check.
- The scope gate covers the SDK `editor` and `apply_patch` executors only. Arbitrary side effects from command/shell tools are not constrained by this file list and require a separate command-authorization policy.
- Reject empty diffs, duplicate check IDs, malformed paths, and paths that escape the workspace.
- Treat skipped, not-run, failed, or cancelled checks as non-success; never infer a successful repair from model text.
- Never auto-accept a patch or silently expand scope.
- Stop on cancellation, repeated failure, scope drift, or configured retry limit.

### Phase 6.4 integration checkpoint

The Cline session bridge now requires `workspaceRoot` and an explicit `approvedPaths` list when a BF2B execution is registered. The list is immutable for that binding and survives state updates. The controller's approved-task entry point passes the current workspace root and the caller-supplied approved file list.

The live tool-approval route checks edit paths before calling Cline's existing approval callback. File-scoped BF2B sessions allow only the explicitly supported read-only tools plus `editor` and `apply_patch`; arbitrary `run_commands`, opaque `skills`, and unknown tools are denied before native approval, preventing shell commands from bypassing the approved file list. `apply_patch` is parsed with the SDK's `computePatchChanges`; all affected entries and move destinations are checked. Paths are checked lexically and against resolved filesystem ancestors to reject symlink escapes.

The controller now requests a separate modal confirmation through the VS Code host before starting a BF2B execution. The modal receives a current pending debugging proposal and displays its evidence identifiers, hypotheses, plan fingerprint, task identifier, task summary, workspace, and exact proposed file list. Only the exact `Approve exact file scope` response transitions that proposal to approved; the Cline bridge receives only those approved proposal paths. Closing the modal or choosing Reject stops the start. The same confirmation is required by the direct session-registration entry point.

**Validation:** the end-to-end proposal approval and file-scope changes passed automated tests and CI run `50661114025` on the exact branch head. Command execution and opaque skill execution remain intentionally disabled within file-scoped BF2B repair sessions; a separately reviewed command-authorization design is required before enabling them.
- Require user review before continuing after a failed or risky repair.

### 6.5 trusted validation evidence boundary

VS Code's existing `VscodeTerminalProcess` exposes shell-integration completion metadata (exit code, termination signal, terminal closure, and unobserved-command state). The new `createControlledRepairValidationCheck` adapter converts only this metadata into a repair check:

- An observed integer exit code of zero is the only outcome recorded as `passed`.
- A non-zero exit code or process termination signal is `failed`; `cancelled` is reserved for an explicit user cancellation event.
- Missing exit codes, terminal closure, or unobserved command completion are `not_run`; none can produce success.
- Raw terminal output is intentionally excluded from the repair ledger to avoid persisting secrets.
- Command identity and duration are validated before metadata enters the ledger.

This adapter is a tested evidence-normalization boundary, **not yet a command runner or a user-facing report workflow**. It must only receive completion details from the host terminal process; caller-supplied exit codes or Cline completion events are not trusted evidence. The next integration increment must require an explicit user action and visible command confirmation, use the existing VS Code terminal manager, and connect the resulting check to the active repair attempt. No command execution is added or enabled by this adapter alone.

### 6.5 — Reporting and regression validation

- [x] Add a deterministic report formatter for changed paths, diff/checkpoint references, recorded commands, exit codes, durations, and validation outcomes.
- [x] Preserve distinct `not_run`, `skipped`, `cancelled`, `failed`, and `passed` states in reports.
- [ ] Validate report generation and malformed metadata through unit tests and CI.
- [ ] Validate the final commit with CI before reporting completion.
- [ ] Complete regression review and update operational guidance.

**Applied-edit evidence integration:** `SdkDiffEditCoordinator` snapshots target files before and after a successful SDK write and reports only byte-level changes observed on disk. The controller correlates those paths with the exact Cline conversation; the session bridge rechecks the active binding and immutable approved scope, retains observed paths for audit after revocation, and revokes a session if an observed change is out of scope. Failed writes, unchanged files, unreadable snapshots, and conversations without a live BF2B binding do not produce applied-path evidence. This evidence records changed paths only; it is not a diff reference, checkpoint, validation result, or proof that a repair passed.

**Integration boundary:** `ControlledRepairReport` currently formats a `ControlledRepairLoop` ledger but is not wired into `SdkController` or the Cline session lifecycle. `DevelopmentExecutionSessionBridge` records task terminal outcomes only; those outcomes are not build, lint, typecheck, or test evidence. Phase 6.5 must remain open until a trusted producer records actual validation results and the report is exposed through an explicit, tested workflow.

## Initial test matrix

| Area | Required cases |
|---|---|
| Approval | no approval, approval, rejection, stale approval, changed plan fingerprint |
| Dispatch | approved task only, duplicate dispatch, unknown task, dependency not complete |
| State | valid transitions, invalid transitions, terminal states, partial completion |
| Cancellation | before dispatch, between tasks, during in-flight task, after completion |
| Runtime evidence | tool success/failure, missing event, malformed event, contradictory model claim |
| Scope control | changed paths outside approval, newly requested tool, added dependency |
| Debugging | diagnostic normalization, secret redaction, bounded retries, user-approved patch only |
| Regression | existing Cline permission prompts, checkpoints, diff review, runtime behavior |

## Exit criteria

- 6.1 state model and tests pass before any execution adapter is implemented.
- 6.2 integration tests demonstrate that BF2B cannot bypass Cline permissions or dispatch unapproved tasks.
- 6.3 and 6.4 demonstrate evidence-based status, bounded retries, cancellation, and explicit repair approval.
- 6.5 reports only recorded execution metadata and preserves distinct validation outcomes; final CI must pass on the exact branch head.
- Final CI is green on the exact branch head.
- Manual VS Code UX remains a deferred external check until the owner asks to perform it; it must not be silently marked complete.

## Explicitly out of scope

- Unrestricted autonomous shell or filesystem access.
- Disabling or replacing existing Cline approvals.
- Automatic commits, pushes, merges, releases, or deployments.
- A parallel agent runtime or a new permission system.
- Claiming successful repair without actual validation evidence.