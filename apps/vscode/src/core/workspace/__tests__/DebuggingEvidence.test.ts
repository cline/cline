import { describe, expect, it } from "bun:test"
import {
	approveDebuggingProposal,
	assertDebuggingProposalApproved,
	createDebuggingProposal,
	normalizeDebugEvidence,
	rejectDebuggingProposal,
} from "../DebuggingEvidence"

describe("DebuggingEvidence", () => {
	it("normalizes compiler, linter, test and runtime diagnostics into observed facts", () => {
		const report = normalizeDebugEvidence([
			{ source: "compiler", message: "TS2322: Type mismatch", file: "src/app.ts", line: 12, column: 4, code: "TS2322" },
			{ source: "linter", message: "Unused variable", file: "src/app.ts", line: 14, severity: "warning" },
			{ source: "test", message: "Expected true to be false", file: "src/app.test.ts", line: 22 },
			{ source: "runtime", message: "Cannot read property", details: "TypeError at app.ts:3", exitCode: 1 },
		])
		expect(report.records).toHaveLength(4)
		expect(new Set(report.records.map((item) => item.source))).toEqual(new Set(["compiler", "linter", "test", "runtime"]))
		expect(report.rejectedCount).toBe(0)
	})

	it("rejects malformed and unsupported diagnostic payloads", () => {
		const report = normalizeDebugEvidence([
			null,
			{ source: "unknown", message: "unsupported" },
			{ source: "compiler", message: " " },
			{ source: "compiler", message: "valid" },
		])
		expect(report.records).toHaveLength(1)
		expect(report.rejectedCount).toBe(3)
	})

	it("deduplicates repeated evidence deterministically", () => {
		const item = { source: "compiler", message: "TS1005 missing token", file: "src/a.ts", line: 3 }
		const report = normalizeDebugEvidence([item, item])
		expect(report.records).toHaveLength(1)
		expect(report.duplicateCount).toBe(1)
	})

	it("redacts credentials and bearer tokens from all retained text", () => {
		const report = normalizeDebugEvidence([{
			source: "runtime",
			message: "Request failed: api_key=super-secret-value-123",
			details: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
		}])
		const serialized = JSON.stringify(report)
		expect(serialized).not.toContain("super-secret-value-123")
		expect(serialized).not.toContain("abcdefghijklmnopqrstuvwxyz012345")
		expect(serialized).toContain("[REDACTED]")
	})

	it("rejects traversal and absolute diagnostic paths", () => {
		const report = normalizeDebugEvidence([
			{ source: "compiler", message: "bad", file: "../../outside.ts" },
			{ source: "compiler", message: "absolute", file: "/etc/passwd" },
		])
		expect(report.records.every((item) => item.file === undefined)).toBe(true)
	})

	it("bounds diagnostic count and total payload size", () => {
		const report = normalizeDebugEvidence(Array.from({ length: 12 }, (_, index) => ({
			source: "test", message: "failure " + index,
		})), { maxDiagnostics: 5 })
		expect(report.records).toHaveLength(5)
		expect(report.truncated).toBe(true)
		const sizeLimited = normalizeDebugEvidence([
			{ source: "runtime", message: "x".repeat(1000) },
			{ source: "runtime", message: "y".repeat(1000) },
		], { maxTotalCharacters: 1000 })
		expect(sizeLimited.records).toHaveLength(0)
		expect(sizeLimited.truncated).toBe(true)
	})

	it("keeps hypotheses separate and requires evidence references", () => {
		const evidence = normalizeDebugEvidence([{ source: "compiler", message: "TS2322", file: "src/a.ts" }])
		const proposal = createDebuggingProposal("plan-1", evidence, [{
			description: "A value has an incompatible type.",
			evidenceIds: [evidence.records[0].id],
		}], ["src/a.ts"])
		expect(proposal.approval).toBe("pending")
		expect(proposal.evidenceIds).toEqual([evidence.records[0].id])
		expect(proposal.proposedPaths).toEqual(["src/a.ts"])
		expect(() => createDebuggingProposal("plan-1", evidence, [{
			description: "Unsubstantiated",
			evidenceIds: ["missing"],
		}], ["src/a.ts"])).toThrow("known evidence")
	})

	it("normalizes Windows separators and rejects unsafe proposed paths", () => {
		const evidence = normalizeDebugEvidence([{ source: "test", message: "failed" }])
		const makeProposal = (proposedPaths: string[]) => createDebuggingProposal("plan-1", evidence, [{
			description: "Investigate the failing test.", evidenceIds: [evidence.records[0].id],
		}], proposedPaths)
		expect(makeProposal(["src\\\\nested\\\\file.ts"]).proposedPaths).toEqual(["src/nested/file.ts"])
		expect(() => makeProposal(["../outside.ts"])).toThrow("inside the workspace")
		expect(() => makeProposal(["/etc/passwd"])).toThrow("inside the workspace")
		expect(() => makeProposal(["src/../outside.ts"])).toThrow("inside the workspace")
	})

	it("requires explicit, current-plan approval before a proposal can be applied", () => {
		const evidence = normalizeDebugEvidence([{ source: "test", message: "failed" }])
		const proposal = createDebuggingProposal("plan-1", evidence, [{
			description: "Investigate the failing assertion.",
			evidenceIds: [evidence.records[0].id],
		}], ["src/a.ts"])
		expect(() => assertDebuggingProposalApproved(proposal, "plan-1")).toThrow("Explicit approval")
		expect(() => approveDebuggingProposal(proposal, "plan-2")).toThrow("stale")
		const approved = approveDebuggingProposal(proposal, "plan-1")
		expect(approved.approval).toBe("approved")
		expect(() => assertDebuggingProposalApproved(approved, "plan-2")).toThrow("stale")
		expect(() => assertDebuggingProposalApproved(approved, "plan-1")).not.toThrow()
		expect(rejectDebuggingProposal(proposal, "plan-1").approval).toBe("rejected")
	})
})
