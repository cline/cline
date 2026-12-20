import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { analyzeProjectArchitecture, formatProjectArchitectureReport } from "../ProjectArchitecture"

describe("BF2B Project Architecture", () => {
	let root: string
	beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "bf2b-project-architecture-")) })
	afterEach(async () => { await rm(root, { recursive: true, force: true }) })

	it("maps relative imports and detects external packages", async () => {
		await mkdir(path.join(root, "src", "utils"), { recursive: true })
		await writeFile(path.join(root, "src", "main.ts"), 'import { helper } from "./utils/helper"\nimport React from "react"\n')
		await writeFile(path.join(root, "src", "utils", "helper.ts"), "export const helper = () => true\n")
		const report = await analyzeProjectArchitecture(root)
		expect(report.filesAnalyzed).toBe(2)
		expect(report.localImports).toBe(1)
		expect(report.externalPackages).toEqual(["react"])
		expect(report.edges).toHaveLength(1)
		expect(report.mermaid).toContain("flowchart TD")
	})
	it("does not scan dependency folders", async () => {
		await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true })
		await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "")
		await writeFile(path.join(root, "entry.ts"), "export const value = 1")
		const report = await analyzeProjectArchitecture(root)
		expect(report.filesAnalyzed).toBe(1)
	})
	it("reports unresolved relative imports instead of guessing", async () => {
		await writeFile(path.join(root, "entry.ts"), 'import "./missing-module"\n')
		const report = await analyzeProjectArchitecture(root)
		expect(report.unresolvedLocalImports).toBe(1)
		expect(report.unresolvedImports[0]).toEqual({ file: "entry.ts", specifier: "./missing-module" })
	})
	it("respects scan limits and formats the report", async () => {
		await writeFile(path.join(root, "a.ts"), "")
		await writeFile(path.join(root, "b.ts"), "")
		const report = await analyzeProjectArchitecture(root, { maxFiles: 1 })
		expect(report.filesAnalyzed).toBe(1)
		expect(report.truncated).toBe(true)
		expect(formatProjectArchitectureReport(report)).toContain("Diagramme Mermaid")
	})
})
