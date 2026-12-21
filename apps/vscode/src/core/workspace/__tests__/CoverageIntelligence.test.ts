import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { analyzeProjectCoverage, formatProjectCoverageReport } from "../CoverageIntelligence"

describe("BF2B Coverage Intelligence", () => {
	let root: string

	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "bf2b-coverage-intelligence-"))
	})

	afterEach(async () => {
		await rm(root, { recursive: true, force: true })
	})

	it("parses LCOV metrics and uncovered line numbers", async () => {
		await mkdir(path.join(root, "coverage"), { recursive: true })
		await writeFile(path.join(root, "coverage", "lcov.info"), [
			"TN:",
			"SF:src/service.ts",
			"DA:1,1",
			"DA:2,0",
			"DA:3,2",
			"LF:3",
			"LH:2",
			"FNF:2",
			"FNH:1",
			"BRF:4",
			"BRH:3",
			"end_of_record",
		].join("\n"))

		const report = await analyzeProjectCoverage(root)

		expect(report.format).toBe("lcov")
		expect(report.reportFile).toBe("coverage/lcov.info")
		expect(report.lines).toEqual({ covered: 2, total: 3, percentage: 66.67 })
		expect(report.functions).toEqual({ covered: 1, total: 2, percentage: 50 })
		expect(report.branches).toEqual({ covered: 3, total: 4, percentage: 75 })
		expect(report.files[0]?.uncoveredLines).toEqual([2])
		expect(formatProjectCoverageReport(report)).toContain("lignes non couvertes : 2")
	})

	it("parses Istanbul JSON and aggregates statement, function and branch coverage", async () => {
		await mkdir(path.join(root, "coverage"), { recursive: true })
		const source = path.join(root, "src", "worker.ts")
		await writeFile(path.join(root, "coverage", "coverage-final.json"), JSON.stringify({
			[source]: {
				s: { "0": 1, "1": 0, "2": 2 },
				f: { "0": 1, "1": 0 },
				b: { "0": [1, 0], "1": [1] },
				statementMap: {
					"0": { start: { line: 1 } },
					"1": { start: { line: 2 } },
					"2": { start: { line: 2 } },
				},
			},
		}))

		const report = await analyzeProjectCoverage(root)

		expect(report.format).toBe("istanbul-json")
		expect(report.lines).toEqual({ covered: 2, total: 2, percentage: 100 })
		expect(report.statements).toEqual({ covered: 2, total: 3, percentage: 66.67 })
		expect(report.functions).toEqual({ covered: 1, total: 2, percentage: 50 })
		expect(report.branches).toEqual({ covered: 2, total: 3, percentage: 66.67 })
		expect(report.files[0]?.uncoveredLines).toEqual([])
	})

	it("ignores coverage paths outside the project root", async () => {
		await writeFile(path.join(root, "lcov.info"), "SF:../../outside.ts\nDA:1,0\nLF:1\nLH:0\nend_of_record")
		const report = await analyzeProjectCoverage(root)
		expect(report.format).toBe("none")
		expect(formatProjectCoverageReport(report)).toContain("Aucun rapport de couverture compatible")
	})

	it("does not read symbolic links or reports above the configured size limit", async () => {
		const target = path.join(root, "target.info")
		await writeFile(target, "SF:src/a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record")
		await symlink(target, path.join(root, "lcov.info"))
		const symlinkReport = await analyzeProjectCoverage(root)
		expect(symlinkReport.format).toBe("none")

		await writeFile(path.join(root, "lcov.info"), "SF:src/a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record" + " ".repeat(1100))
		const sizeLimitedReport = await analyzeProjectCoverage(root, { maxReportBytes: 1024 })
		expect(sizeLimitedReport.format).toBe("none")
	})

	it("reports missing coverage without claiming tests were executed", async () => {
		const report = await analyzeProjectCoverage(root)
		const formatted = formatProjectCoverageReport(report)
		expect(report.format).toBe("none")
		expect(formatted).toContain("Aucun rapport de couverture compatible détecté")
		expect(formatted).toContain("Aucun test, script ou commande")
	})
})
