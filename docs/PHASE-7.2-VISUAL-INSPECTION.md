# Phase 7.2 — Visual Browser Inspection & Design References

## Status

- Phase: 7.2
- Status: implementation integrated; automated CI validated; manual VS Code validation pending
- Prerequisite: Phase 7.1 responsive inspection is integrated and its automated CI is green.
- External validation: the manual VS Code test on the maintainer's computer remains postponed.
- Branch: `bf2b-development`

## Objective

Extend browser inspection from viewport-dimension checks to evidence-based visual review. The feature must capture reproducible page screenshots at explicit viewport sizes and make supplied design references available to the inspection workflow without claiming that a visual defect exists unless evidence supports it.

## Scope

### In scope

1. Capture a screenshot for each requested viewport using the existing browser session and page.
2. Reuse the viewport validation rules and restore the original viewport in a `finally` block.
3. Return structured metadata for each capture: viewport name, width, height, capture timestamp, and screenshot artifact reference.
4. Accept design-reference metadata supplied by the caller (label and local artifact path or supported URI); do not silently fetch arbitrary remote resources.
5. Produce a report that clearly separates:
   - captured browser evidence;
   - supplied design-reference metadata;
   - automated findings;
   - findings requiring human visual review.
6. Keep capture failures explicit and preserve cleanup behavior.
7. Add unit tests for viewport validation, capture sequencing, viewport restoration, failure handling, and report formatting.

### Out of scope for this phase

- Autonomous design changes or code edits based only on screenshot differences.
- Claiming semantic visual equivalence from dimensions or pixel similarity alone.
- Uploading screenshots or design files to external services without explicit user approval.
- Automatically importing private Figma files or accessing a user's Figma workspace without an authorized connector and explicit user action.
- Replacing the existing responsive overflow inspection.

## Functional requirements

- **VB-01 — Deterministic capture:** capture one screenshot per normalized viewport in caller-specified order.
- **VB-02 — Viewport restoration:** restore the exact original viewport even when a screenshot fails.
- **VB-03 — Explicit evidence:** each successful capture must have metadata linking it to its viewport; failed captures must be represented as failures, not success placeholders.
- **VB-04 — Reference provenance:** reference label and source must be preserved in the report. A reference is not considered inspected merely because its metadata was supplied.
- **VB-05 — Safe reference handling:** reject unsupported schemes and avoid implicit network retrieval. Local paths must be treated as metadata unless a trusted local-file access path is explicitly implemented.
- **VB-06 — Honest findings:** automated output may report capture status and measurable facts. Subjective layout, typography, color, spacing, and visual hierarchy judgments must be marked as requiring visual review unless a validated comparison engine is implemented.
- **VB-07 — Cleanup:** browser resources must be closed by the command owner in all success and failure paths.
- **VB-08 — Backward compatibility:** existing responsive inspection command and report must continue to work.

## Proposed implementation sequence

1. Review available Puppeteer screenshot APIs and existing artifact/output-channel conventions.
2. Implement a typed visual-inspection service with injected screenshot destination handling.
3. Add unit tests using a mocked Puppeteer page; avoid dependence on the maintainer's desktop.
4. Expose a VS Code command that collects the target URL and optional reference metadata, then writes a clear evidence report.
5. Run the full workspace CI; fix all failures before proceeding.
6. Review privacy, file handling, browser cleanup, and command registration.
7. Keep the manual VS Code validation explicitly pending until the maintainer runs it.

## Acceptance criteria

- All requested viewport captures are produced in deterministic order.
- The original viewport is restored after both successful and failed captures.
- A failed capture cannot be reported as a successful inspection.
- Reference metadata is preserved with provenance and is not represented as an automated visual comparison.
- No arbitrary remote reference is fetched implicitly.
- Existing Phase 7.1 responsive tests and command remain green.
- New unit tests, typecheck, lint, SDK/CLI builds, and VS Code compilation pass in GitHub Actions.
- Manual desktop validation is reported separately and is never inferred from CI.

## Implementation record

- **Service:** `apps/vscode/src/services/browser/ResponsiveInspection.ts` implements ordered PNG capture, per-viewport success/failure records, original-viewport restoration, reference provenance validation, and JSON manifest persistence.
- **Browser integration:** `BrowserSession` exposes the capture operation only while a browser page is active.
- **VS Code entry point:** `BF2B: Capture Visual Inspection` collects the target URL and optional reference metadata, stores artifacts under extension global storage, reports results, and closes the browser in a `finally` path.
- **Artifacts:** each inspection writes `visual-inspection-manifest.json` alongside the PNG captures.
- **Automated evidence:** commit `d9863ad1b85379a0ecc336c04490e7e882fd4067`; GitHub Actions run `50699938529` completed successfully. The run included SDK builds, CLI build, workspace typecheck, lint, VS Code extension compilation, and VS Code extension unit tests.
- **Manual validation:** intentionally postponed at the maintainer's request; it is not covered by the CI result.
- **Known limitation:** design references are retained as provenance metadata only. No Figma file is downloaded, parsed, or visually compared. Screenshot evidence is generated, but visual judgments still require human review.

## Repository audit notes

At the start of this phase, the repository contains the Phase 7.1 responsive inspection service and command. The tracked documentation inventory does not contain a Phase 7.2 specification or supplied Figma reference artifact. This document therefore establishes a conservative implementation baseline; concrete Figma URLs/files can be attached later and must retain their source provenance.
