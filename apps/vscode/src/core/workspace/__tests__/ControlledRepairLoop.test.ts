import { describe, expect, it } from "bun:test"
import { approveDebuggingProposal, createDebuggingProposal, normalizeDebugEvidence } from "../DebuggingEvidence"
import {
	cancelControlledRepairLoop,
	createControlledRepairLoop,
	finishControlledRepairAttempt,
	startControlledRepairAttempt,
} from "../ControlledRepairLoop"

function approvedProposal() {
	const evidence = normalizeDebugEvidence([{ source: "test", message: "regression test failed" }])
	const pending = createDebuggingProposal("plan-1", evidence, [{
		description: "Investigate the failing regression.",
		evidenceIds: [evidence.records[0].id],
	}])
	return approveDebuggingProposal(pending, "plan-1")
}

describe("ControlledRepairLoop", () => {
	it("requires a current approved proposal and binds attempts to approved scope", () => {
		const loop = createControlledRepairLoop("plan-1", ["src/a.ts"])
		const evidence = normalizeDebugEvidence([{ source: "test", message: "failed" }])
		const pending = createDebuggingProposal("plan-1", evidence, [{
			description: "Fix the failing test", evidenceIds: [evidence.records[0].id],
		}])
		expect(() => startControlledRepairAttempt(loop, pending, "plan-1")).toThrow("Explicit approval")
		expect(() => startControlledRepairAttempt(loop, approvedProposal(), "plan-2")).toThrow("stale")
	})

	it("allows one active attempt and requires a fresh diff plus validation", () => {
		const loop = createControlledRepairLoop("plan-1", ["src/a.ts"])
		const running = startControlledRepairAttempt(loop, approvedProposal(), "plan-1")
		expect(() => startControlledRepairAttempt(running, approvedProposal(), "plan-1")).toThrow("already running")
		expect(() => finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "", checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})).toThrow("fresh diff")
	})

	it("marks success only when every reported validation check passed", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"]), approvedProposal(), "plan-1")
		const done = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [
				{ id: "build", status: "passed" }, { id: "typecheck", status: "passed" },
				{ id: "lint", status: "passed" }, { id: "vscode-compile", status: "passed" },
				{ id: "tests", status: "passed" },
			], scopeDrift: false,
		})
		expect(done.status).toBe("succeeded")
	})

	it("requires user review after failed, skipped or not-run validation", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"], { maxAttempts: 2 }), approvedProposal(), "plan-1")
		const review = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "failed" }, { id: "lint", status: "skipped" }], scopeDrift: false,
		})
		expect(review.status).toBe("review_required")
		expect(() => startControlledRepairAttempt(review, approvedProposal(), "plan-1")).toThrow("User review")
		const retry = startControlledRepairAttempt(review, approvedProposal(), "plan-1", true)
		expect(retry.status).toBe("running")
	})

	it("stops immediately on scope drift and after the configured attempt limit", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"]), approvedProposal(), "plan-1")
		const drift = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/other.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})
		expect(drift.status).toBe("stopped")
		const bounded = createControlledRepairLoop("plan-1", ["src/a.ts"], { maxAttempts: 1 })
		const attempt = startControlledRepairAttempt(bounded, approvedProposal(), "plan-1")
		const failed = finishControlledRepairAttempt(attempt, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "failed" }], scopeDrift: false,
		})
		expect(startControlledRepairAttempt(failed, approvedProposal(), "plan-1", true).status).toBe("stopped")
	})

	it("does not succeed when required validation checks are missing", () => {
\t\tconst running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"]), approvedProposal(), "plan-1")
\t\tconst incomplete = finishControlledRepairAttempt(running, {
\t\t\tattempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
\t\t\tchecks: [{ id: "tests", status: "passed" }], scopeDrift: false,
\t\t})
\t\texpect(incomplete.status).toBe("review_required")
\t\texpect(incomplete.attempts[0].checks.filter((check) => check.status === "not_run").map((check) => check.id)).toEqual([
\t\t\t"build", "typecheck", "lint", "vscode-compile",
\t\t])
\t})

\tit("rejects empty diffs, duplicate checks and paths escaping the workspace", () => {
\t\tconst running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"]), approvedProposal(), "plan-1")
\t\texpect(() => finishControlledRepairAttempt(running, {
\t\t\tattempt: 1, changedPaths: [], diffReference: "diff://attempt-1",
\t\t\tchecks: [{ id: "tests", status: "passed" }], scopeDrift: false,
\t\t})).toThrow("changed paths")
\t\texpect(() => finishControlledRepairAttempt(running, {
\t\t\tattempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
\t\t\tchecks: [{ id: "tests", status: "passed" }, { id: "tests", status: "passed" }], scopeDrift: false,
\t\t})).toThrow("Duplicate")
\t\texpect(() => finishControlledRepairAttempt(running, {
\t\t\tattempt: 1, changedPaths: ["../outside.ts"], diffReference: "diff://attempt-1",
\t\t\tchecks: [{ id: "tests", status: "passed" }], scopeDrift: false,
\t\t})).toThrow("workspace")
\t})

\tit("normalizes Windows separators before checking approved paths", () => {
\t\tconst running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src\\a.ts"]), approvedProposal(), "plan-1")
\t\tconst result = finishControlledRepairAttempt(running, {
\t\t\tattempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
\t\t\tchecks: [
\t\t\t\t{ id: "build", status: "passed" }, { id: "typecheck", status: "passed" },
\t\t\t\t{ id: "lint", status: "passed" }, { id: "vscode-compile", status: "passed" },
\t\t\t\t{ id: "tests", status: "passed" },
\t\t\t], scopeDrift: false,
\t\t})
\t\texpect(result.status).toBe("succeeded")
\t})

\tit("cancellation prevents future attempts", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", ["src/a.ts"]), approvedProposal(), "plan-1")
		const stopped = cancelControlledRepairLoop(running)
		expect(stopped.status).toBe("stopped")
		expect(() => startControlledRepairAttempt(stopped, approvedProposal(), "plan-1")).toThrow("not active")
	})
})
