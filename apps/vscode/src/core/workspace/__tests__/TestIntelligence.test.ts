import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { analyzeProjectTests, formatTestIntelligenceReport } from "../TestIntelligence"

describe("BF2B Test Intelligence", () => {
	let root: string

	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "bf2b-test-intelligence-"))
	})

	afterEach(async () => {
		await rm(root, { recursive: true, force: true })
	})

	it("detects test files, frameworks, scripts and source files without matching tests", async () => {
		await mkdir(path.join(root, "src", "__tests__"), { recursive: true })
		await writeFile(path.join(root, "package.json"), JSON.stringify({
			devDependencies: { vitest: "^3.0.0" },
			scripts: { test: "vitest run", "test:unit": "vitest run src" },
		}))
		await writeFile(path.join(root, "src", "service.ts"), "export const service = () => true")
		await writeFile(path.join(root, "src", "__tests__", "service.test.ts"), "import { describe } from 'vitest'")
		await mkdir(path.join(root, "src", "__tests__", "fixtures"), { recursive: true })
		await writeFile(path.join(root, "src", "__tests__", "fixtures", "snapshot.test.ts"), "")
		await writeFile(path.join(root, "src", "uncovered.ts"), "export const uncovered = () => false")
		await writeFile(path.join(root, "vitest.config.ts"), "export default {}")

		const report = await analyzeProjectTests(root)

		expect(report.testFileCount).toBe(1)
		expect(report.sourceFileCount).toBe(2)
		expect(report.testFrameworks).toContain("Vitest")
		expect(report.testConfigurations).toContain("vitest.config.ts")
		expect(report.testScripts.some((script) => script.startsWith("test: "))).toBe(true)
		expect(report.unmatchedSourceFiles).toContain("src/uncovered.ts")
		expect(report.unmatchedSourceFiles).not.toContain("src/service.ts")
	})

	it("recognizes Go, Python and Bun test conventions", async () => {
		await mkdir(path.join(root, "go", "pkg"), { recursive: true })
		await mkdir(path.join(root, "python"), { recursive: true })
		await writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { "test:unit": "bun scripts/run-bun-unit-tests.ts" } }))
		await writeFile(path.join(root, "go", "pkg", "service.go"), "package pkg")
		await writeFile(path.join(root, "go", "pkg", "service_test.go"), "package pkg")
		await writeFile(path.join(root, "python", "worker.py"), "def worker(): pass")
		await writeFile(path.join(root, "python", "test_worker.py"), "def test_worker(): pass")

		const report = await analyzeProjectTests(root)

		expect(report.testFileCount).toBe(2)
		expect(report.testFrameworks).toContain("Go test")
		expect(report.testFrameworks).toContain("pytest")
		expect(report.testFrameworks).toContain("Bun Test")
		expect(report.unmatchedSourceFiles).toEqual([])
	})

	it("ignores generated folders and does not follow symbolic links", async () => {
		await mkdir(path.join(root, "node_modules", "hidden"), { recursive: true })
		await mkdir(path.join(root, "src"), { recursive: true })
		await writeFile(path.join(root, "node_modules", "hidden", "ignored.test.ts"), "")
		await writeFile(path.join(root, "src", "visible.test.ts"), "")
		await symlink(path.join(root, "node_modules", "hidden"), path.join(root, "linked"))
		const report = await analyzeProjectTests(root)
		expect(report.testFileCount).toBe(1)
		expect(report.filesScanned).toBe(1)
	})

	it("respects scan limits and reports incomplete inventory", async () => {
		await writeFile(path.join(root, "a.ts"), "")
		await writeFile(path.join(root, "b.test.ts"), "")
		await writeFile(path.join(root, "c.ts"), "")
		const report = await analyzeProjectTests(root, { maxFiles: 2 })
		expect(report.filesScanned).toBe(2)
		expect(report.truncated).toBe(true)
		expect(report.limitations.some((item) => item.includes("limite"))).toBe(true)
	})

	it("formats limitations and does not claim test execution or coverage", async () => {
		await writeFile(path.join(root, "entry.ts"), "export const value = 1")
		const report = await analyzeProjectTests(root)
		const formatted = formatTestIntelligenceReport(report)
		expect(formatted).toContain("Test Intelligence & TDD")
		expect(formatted).toContain("Aucune couverture réelle n’est calculée")
		expect(formatted).toContain("aucun test n’a été exécuté")
	})
})
