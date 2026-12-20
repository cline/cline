import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { diagnoseProjectCode, formatCodeDiagnosticReport } from "../CodeDiagnostic"

describe("BF2B Code Diagnostic", () => {
	let root: string
	beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "bf2b-code-diagnostic-")) })
	afterEach(async () => { await rm(root, { recursive: true, force: true }) })

	it("detects maintainability and security patterns", async () => {
		await writeFile(path.join(root, "app.ts"), [
			"// TODO: finish this",
			"const value: any = 1",
			"// @ts-ignore",
			"const result = eval(input)",
			"console.log(result)",
		].join("\n"))
		const report = await diagnoseProjectCode(root)
		expect(report.findings.map((finding) => finding.ruleId)).toEqual([
			"BF2B-TODO", "BF2B-TS-ANY", "BF2B-TS-SUPPRESSION", "BF2B-DYNAMIC-CODE", "BF2B-DEBUG-LOG",
		])
		expect(formatCodeDiagnosticReport(report)).toContain("analyse heuristique")
	})

	it("redacts possible credential values", async () => {
		await writeFile(path.join(root, "config.ts"), 'const apiKey = "super-secret-value-123"')
		const report = await diagnoseProjectCode(root)
		expect(report.findings).toHaveLength(1)
		expect(report.findings[0].ruleId).toBe("BF2B-POSSIBLE-SECRET")
		expect(report.findings[0].evidence).toContain("[VALEUR MASQUÉE]")
		expect(JSON.stringify(report)).not.toContain("super-secret-value-123")
	})

	it("ignores dependency and environment files", async () => {
		await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true })
		await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "eval(x)")
		await writeFile(path.join(root, ".env"), 'API_KEY="sensitive-value-123"')
		await writeFile(path.join(root, "entry.ts"), "const safe = true")
		const report = await diagnoseProjectCode(root)
		expect(report.filesScanned).toBe(1)
		expect(report.findings).toHaveLength(0)
	})

	it("respects file limits", async () => {
		await writeFile(path.join(root, "a.ts"), "TODO")
		await writeFile(path.join(root, "b.ts"), "TODO")
		const report = await diagnoseProjectCode(root, { maxFiles: 1 })
		expect(report.filesScanned).toBe(1)
		expect(report.truncated).toBe(true)
	})
})
