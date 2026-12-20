import { describe, expect, it } from "bun:test"
import { formatControlledRepairReport } from "../ControlledRepairReport"
import type { ControlledRepairLoop } from "../ControlledRepairLoop"

describe("formatControlledRepairReport", () => {
	it("reports recorded commands, exit codes, durations and distinct check outcomes", () => {
		const loop: ControlledRepairLoop = {
			planFingerprint: "plan-1",
			approvedPaths: ["src/a.ts"],
			requiredCheckIds: ["tests"],
			maxAttempts: 2,
			attempts: [{
				attempt: 1,
				changedPaths: ["src/a.ts"],
				diffReference: "diff://one",
				checkpointReference: "checkpoint://one",
				checks: [
					{ id: "tests", status: "failed", command: "bun test", exitCode: 1, durationMs: 1250 },
					{ id: "lint", status: "skipped" },
					{ id: "typecheck", status: "not_run" },
					{ id: "build", status: "cancelled" },
				],
				scopeDrift: false,
			}],
			status: "review_required",
			cancelRequested: false,
			lastFailureReviewed: false,
		}
		const output = formatControlledRepairReport(loop)
		expect(output).toContain("Command run: bun test")
		expect(output).toContain("Exit code: 1")
		expect(output).toContain("Duration: 1250 ms")
		for (const status of ["FAIL", "SKIPPED", "NOT RUN", "CANCELLED"]) expect(output).toContain(status)
		expect(output).toContain("checkpoint://one")
	})

	it("redacts credential-like values and does not invent absent command metadata", () => {
		const loop: ControlledRepairLoop = {
			planFingerprint: "plan-1",
			approvedPaths: ["src/a.ts"],
			requiredCheckIds: ["tests"],
			maxAttempts: 1,
			attempts: [{
				attempt: 1,
				changedPaths: ["src/a.ts"],
				diffReference: "diff://one",
				checks: [{ id: "tests", status: "passed", command: "tool --api-key=secret-value" }],
				scopeDrift: false,
			}],
			status: "succeeded",
			cancelRequested: false,
			lastFailureReviewed: true,
		}
		const output = formatControlledRepairReport(loop)
		expect(output).toContain("[REDACTED]")
		expect(output).not.toContain("secret-value")
		expect(output).not.toContain("Exit code:")
		expect(output).not.toContain("Duration:")
		expect(output).toContain("Checkpoint reference: Not recorded")
	})
	it("escapes untrusted report fields and flattens injected lines", () => {
		const loop: ControlledRepairLoop = {
			planFingerprint: "plan-1\n## injected heading",
			approvedPaths: ["src/[x]*.ts"],
			requiredCheckIds: ["tests"],
			maxAttempts: 1,
			attempts: [{
				attempt: 1,
				changedPaths: ["src/[x]*.ts"],
				diffReference: "diff://attempt",
				checks: [{ id: "tests", status: "failed", detail: "<img src=x> **injected**\n# second line" }],
				scopeDrift: false,
			}],
			status: "review_required",
			cancelRequested: false,
			lastFailureReviewed: false,
		}
		const output = formatControlledRepairReport(loop)
		expect(output).toContain("plan-1 \\#\\# injected heading")
		expect(output).toContain("src/\\[x\\]\\*\\.ts")
		expect(output).toContain("\\<img")
		expect(output).toContain("\\*\\*injected\\*\\*")
		expect(output).not.toContain("\n# second line")
	})

})
