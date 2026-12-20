import { describe, expect, it } from "bun:test"
import { approveDebuggingProposal, createDebuggingProposal, normalizeDebugEvidence } from "../DebuggingEvidence"
import {
	cancelControlledRepairLoop,
	createControlledRepairLoop,
	finishControlledRepairAttempt,
	finishControlledRepairAttemptFromObservedPaths,
	startControlledRepairAttempt,
} from "../ControlledRepairLoop"

function approvedProposal() {
	const evidence = normalizeDebugEvidence([{ source: "test", message: "regression test failed" }])
	const pending = createDebuggingProposal("plan-1", evidence, [{
		description: "Investigate the failing regression.",
		evidenceIds: [evidence.records[0].id],
	}], ["src/a.ts"])
	return approveDebuggingProposal(pending, "plan-1")
}

describe("ControlledRepairLoop", () => {
	it("requires a current approved proposal and binds attempts to approved scope", () => {
		const loop = createControlledRepairLoop("plan-1", approvedProposal())
		const evidence = normalizeDebugEvidence([{ source: "test", message: "failed" }])
		const pending = createDebuggingProposal("plan-1", evidence, [{
			description: "Fix the failing test", evidenceIds: [evidence.records[0].id],
		}], ["src/a.ts"])
		expect(() => startControlledRepairAttempt(loop, pending, "plan-1")).toThrow("Explicit approval")
		expect(() => startControlledRepairAttempt(loop, approvedProposal(), "plan-2")).toThrow("stale")
	})

	it("allows one active attempt and requires a fresh diff plus validation", () => {
		const loop = createControlledRepairLoop("plan-1", approvedProposal())
		const running = startControlledRepairAttempt(loop, approvedProposal(), "plan-1")
		expect(() => startControlledRepairAttempt(running, approvedProposal(), "plan-1")).toThrow("already running")
		expect(() => finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "", checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})).toThrow("fresh diff")
	})

	it("marks success only when every reported validation check passed", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const done = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [
				{ id: "build", status: "passed", command: "bun run build", exitCode: 0 },
				{ id: "typecheck", status: "passed", command: "bun run typecheck", exitCode: 0 },
				{ id: "lint", status: "passed", command: "bun run lint", exitCode: 0 },
				{ id: "vscode-compile", status: "passed", command: "bun run compile", exitCode: 0 },
				{ id: "tests", status: "passed", command: "bun run test", exitCode: 0 },
			], scopeDrift: false,
		})
		expect(done.status).toBe("succeeded")
	})

	it("does not declare success when passed checks lack observed command and zero exit-code metadata", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const done = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [
				{ id: "build", status: "passed" }, { id: "typecheck", status: "passed" },
				{ id: "lint", status: "passed" }, { id: "vscode-compile", status: "passed" },
				{ id: "tests", status: "passed" },
			], scopeDrift: false,
		})
		expect(done.status).toBe("review_required")
	})

	it("requires user review after failed, skipped or not-run validation", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal(), { maxAttempts: 2 }), approvedProposal(), "plan-1")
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
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const drift = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/other.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})
		expect(drift.status).toBe("stopped")
		const bounded = createControlledRepairLoop("plan-1", approvedProposal(), { maxAttempts: 1 })
		const attempt = startControlledRepairAttempt(bounded, approvedProposal(), "plan-1")
		const failed = finishControlledRepairAttempt(attempt, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "failed" }], scopeDrift: false,
		})
		expect(startControlledRepairAttempt(failed, approvedProposal(), "plan-1", true).status).toBe("stopped")
	})

	it("does not succeed when required validation checks are missing", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const incomplete = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})
		expect(incomplete.status).toBe("review_required")
		expect(incomplete.attempts[0].checks.filter((check) => check.status === "not_run").map((check) => check.id)).toEqual([
			"build", "typecheck", "lint", "vscode-compile",
		])
	})

	it("rejects empty diffs, duplicate checks and paths escaping the workspace", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		expect(() => finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: [], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})).toThrow("changed paths")
		expect(() => finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }, { id: "tests", status: "passed" }], scopeDrift: false,
		})).toThrow("Duplicate")
		expect(() => finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["../outside.ts"], diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }], scopeDrift: false,
		})).toThrow("workspace")
	})

	it("normalizes Windows separators before checking approved paths", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const result = finishControlledRepairAttempt(running, {
			attempt: 1, changedPaths: ["src/a.ts"], diffReference: "diff://attempt-1",
			checks: [
				{ id: "build", status: "passed", command: "bun run build", exitCode: 0 },
				{ id: "typecheck", status: "passed", command: "bun run typecheck", exitCode: 0 },
				{ id: "lint", status: "passed", command: "bun run lint", exitCode: 0 },
				{ id: "vscode-compile", status: "passed", command: "bun run compile", exitCode: 0 },
				{ id: "tests", status: "passed", command: "bun run test", exitCode: 0 },
			], scopeDrift: false,
		})
		expect(result.status).toBe("succeeded")
	})

	it("finishes from bridge-observed paths bound to the same plan fingerprint", () => {
		const running = startControlledRepairAttempt(
			createControlledRepairLoop("plan-1", approvedProposal()),
			approvedProposal(),
			"plan-1",
		)
		const result = finishControlledRepairAttemptFromObservedPaths(running, {
			attempt: 1,
			diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" }],
			scopeDrift: false,
		}, { planFingerprint: "plan-1", appliedPaths: ["src/a.ts"] })
		expect(result.attempts[0].changedPaths).toEqual(["src/a.ts"])
		expect(result.status).toBe("review_required")
	})

	it("rejects observed edit evidence from another plan or with no applied paths", () => {
		const running = startControlledRepairAttempt(
			createControlledRepairLoop("plan-1", approvedProposal()),
			approvedProposal(),
			"plan-1",
		)
		const result = {
			attempt: 1,
			diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" as const }],
			scopeDrift: false,
		}
		expect(() => finishControlledRepairAttemptFromObservedPaths(running, result, {
			planFingerprint: "plan-2", appliedPaths: ["src/a.ts"],
		})).toThrow("different repair plan")
		expect(() => finishControlledRepairAttemptFromObservedPaths(running, result, {
			planFingerprint: "plan-1", appliedPaths: [],
		})).toThrow("Observed applied paths")
	})

	it("cancellation prevents future attempts", () => {
		const running = startControlledRepairAttempt(createControlledRepairLoop("plan-1", approvedProposal()), approvedProposal(), "plan-1")
		const stopped = cancelControlledRepairLoop(running)
		expect(stopped.status).toBe("stopped")
		expect(() => startControlledRepairAttempt(stopped, approvedProposal(), "plan-1")).toThrow("not active")
	})
	it("rejects malformed recorded validation metadata", () => {
		const makeRunning = () => startControlledRepairAttempt(
			createControlledRepairLoop("plan-1", approvedProposal()),
			approvedProposal(),
			"plan-1",
		)
		const baseResult = {
			attempt: 1,
			changedPaths: ["src/a.ts"],
			diffReference: "diff://attempt-1",
			checks: [{ id: "tests", status: "passed" as const }],
			scopeDrift: false,
		}
		expect(() => finishControlledRepairAttempt(makeRunning(), {
			...baseResult, checks: [{ id: "tests", status: "passed", command: " " }],
		})).toThrow("Invalid validation command")
		expect(() => finishControlledRepairAttempt(makeRunning(), {
			...baseResult, checks: [{ id: "tests", status: "passed", exitCode: 1.5 }],
		})).toThrow("Invalid validation exit code")
		expect(() => finishControlledRepairAttempt(makeRunning(), {
			...baseResult, checks: [{ id: "tests", status: "passed", durationMs: -1 }],
		})).toThrow("Invalid validation duration")
		expect(() => finishControlledRepairAttempt(makeRunning(), {
			...baseResult, checkpointReference: " ",
		})).toThrow("Invalid checkpoint reference")
	})

})
