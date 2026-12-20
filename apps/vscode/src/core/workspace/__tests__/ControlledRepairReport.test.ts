import { describe, expect, it } from "bun:test"
import { formatControlledRepairReport } from "../ControlledRepairReport"
import type { ControlledRepairLoop } from "../ControlledRepairLoop"

describe("formatControlledRepairReport", () => {
\tit("reports only recorded commands, exit codes, durations and distinct check outcomes", () => {
\t\tconst loop: ControlledRepairLoop = {
\t\t\tplanFingerprint: "plan-1",
\t\t\tapprovedPaths: ["src/a.ts"],
\t\t\trequiredCheckIds: ["tests"],
\t\t\tmaxAttempts: 2,
\t\t\tattempts: [{
\t\t\t\tattempt: 1,
\t\t\t\tchangedPaths: ["src/a.ts"],
\t\t\t\tdiffReference: "diff://one",
\t\t\t\tcheckpointReference: "checkpoint://one",
\t\t\t\tchecks: [
\t\t\t\t\t{ id: "tests", status: "failed", command: "bun test", exitCode: 1, durationMs: 1250 },
\t\t\t\t\t{ id: "lint", status: "skipped" },
\t\t\t\t\t{ id: "typecheck", status: "not_run" },
\t\t\t\t\t{ id: "build", status: "cancelled" },
\t\t\t\t],
\t\t\t\tscopeDrift: false,
\t\t\t}],
\t\t\tstatus: "review_required",
\t\t\tcancelRequested: false,
\t\t\tlastFailureReviewed: false,
\t\t}
\t\tconst report = formatControlledRepairReport(loop)
\t\texpect(report).toContain("Command run: \`bun test\`")
\t\texpect(report).toContain("Exit code: 1")
\t\texpect(report).toContain("Duration: 1250 ms")
\t\tfor (const status of ["FAIL", "SKIPPED", "NOT RUN", "CANCELLED"]) expect(report).toContain(status)
\t\texpect(report).toContain("checkpoint://one")
\t})

\tit("redacts credential-like values and does not invent absent command metadata", () => {
\t\tconst loop: ControlledRepairLoop = {
\t\t\tplanFingerprint: "plan-1",
\t\t\tapprovedPaths: ["src/a.ts"],
\t\t\trequiredCheckIds: ["tests"],
\t\t\tmaxAttempts: 1,
\t\t\tattempts: [{
\t\t\t\tattempt: 1,
\t\t\t\tchangedPaths: ["src/a.ts"],
\t\t\t\tdiffReference: "diff://one",
\t\t\t\tchecks: [{ id: "tests", status: "passed", command: "tool --api-key=secret-value" }],
\t\t\t\tscopeDrift: false,
\t\t\t}],
\t\t\tstatus: "succeeded",
\t\t\tcancelRequested: false,
\t\t\tlastFailureReviewed: true,
\t\t}
\t\tconst report = formatControlledRepairReport(loop)
\t\texpect(report).toContain("[REDACTED]")
\t\texpect(report).not.toContain("secret-value")
\t\texpect(report).not.toContain("Exit code:")
\t\texpect(report).not.toContain("Duration:")
\t\texpect(report).not.toContain("Checkpoint reference: checkpoint")
\t})
})
