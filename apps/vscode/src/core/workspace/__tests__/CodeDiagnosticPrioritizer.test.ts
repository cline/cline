import { describe, expect, it } from "bun:test"
import type { CodeDiagnosticReport } from "../CodeDiagnostic"
import { formatIntelligentDiagnosticReport, prioritizeCodeDiagnostic } from "../CodeDiagnosticPrioritizer"

function makeReport(findings: CodeDiagnosticReport["findings"]): CodeDiagnosticReport {
	const counts: CodeDiagnosticReport["counts"] = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
	for (const finding of findings) counts[finding.severity]++
	return { filesScanned: 4, findings, truncated: false, counts }
}

describe("BF2B Intelligent Diagnostic Prioritizer", () => {
	it("orders findings by priority and downgrades low-confidence findings", () => {
		const report = prioritizeCodeDiagnostic(makeReport([
			{ ruleId: "BF2B-SHELL-EXEC", severity: "medium", file: "z.ts", line: 8, evidence: "exec()", recommendation: "Review inputs", confidence: "low" },
			{ ruleId: "BF2B-DYNAMIC-CODE", severity: "high", file: "b.ts", line: 3, evidence: "eval()", recommendation: "Avoid dynamic code", confidence: "medium" },
			{ ruleId: "BF2B-TODO", severity: "info", file: "a.ts", line: 1, evidence: "TODO", recommendation: "Review task", confidence: "high" },
		]))
		expect(report.findings.map((item) => item.priority)).toEqual(["P2", "P3", "P3"])
		expect(report.findings[0].cause.length).toBeGreaterThan(0)
		expect(report.findings[0].impact.length).toBeGreaterThan(0)
	})

	it("calculates a bounded indicative score and risk level", () => {
		const report = prioritizeCodeDiagnostic(makeReport([
			{ ruleId: "BF2B-DYNAMIC-CODE", severity: "high", file: "a.ts", line: 1, evidence: "eval()", recommendation: "Review", confidence: "high" },
		]))
		expect(report.qualityScore).toBe(88)
		expect(report.riskLevel).toBe("moderate")
		expect(report.qualityScore).toBeGreaterThanOrEqual(0)
		expect(report.qualityScore).toBeLessThanOrEqual(100)
	})

	it("handles empty reports and explains score limitations", () => {
		const report = prioritizeCodeDiagnostic(makeReport([]))
		expect(report.qualityScore).toBe(100)
		expect(report.riskLevel).toBe("low")
		expect(report.priorityCounts).toEqual({ P0: 0, P1: 0, P2: 0, P3: 0 })
		expect(formatIntelligentDiagnosticReport(report)).toContain("lecture seule")
		expect(report.limitations).toContain("indicatif")
	})
})
