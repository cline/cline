import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { analyzeProject, formatProjectAnalysisReport } from "../ProjectIntelligence"

describe("BF2B Project Intelligence", () => {
	let root: string

	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "bf2b-project-intelligence-"))
	})

	afterEach(async () => {
		await rm(root, { recursive: true, force: true })
	})

	it("detects languages, frameworks, scripts and package managers", async () => {
		await mkdir(path.join(root, "src"), { recursive: true })
		await writeFile(
			path.join(root, "package.json"),
			JSON.stringify({
				name: "sample-app",
				dependencies: { react: "^19.0.0", next: "^15.0.0" },
				scripts: { build: "next build", test: "vitest" },
			}),
		)
		await writeFile(path.join(root, "src", "index.tsx"), "export const App = () => null")
		await writeFile(path.join(root, "tsconfig.json"), "{}")
		await writeFile(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'")

		const report = await analyzeProject(root)

		expect(report.projectName).toBe(path.basename(root))
		expect(report.languages).toContainEqual({ name: "TypeScript", files: 1 })
		expect(report.frameworks).toEqual(["Next.js", "React"])
		expect(report.packageManagers).toEqual(["pnpm"])
		expect(report.scripts).toEqual(["build", "test"])
		expect(report.configurationFiles).toContain("tsconfig.json")
	})

	it("ignores generated and dependency directories", async () => {
		await mkdir(path.join(root, "node_modules", "hidden"), { recursive: true })
		await mkdir(path.join(root, "src"), { recursive: true })
		await writeFile(path.join(root, "node_modules", "hidden", "ignored.js"), "")
		await writeFile(path.join(root, "src", "visible.py"), "")
		const report = await analyzeProject(root)
		expect(report.filesScanned).toBe(1)
		expect(report.languages).toEqual([{ name: "Python", files: 1 }])
	})

	it("respects the maximum file count", async () => {
		await writeFile(path.join(root, "a.ts"), "")
		await writeFile(path.join(root, "b.ts"), "")
		await writeFile(path.join(root, "c.ts"), "")
		const report = await analyzeProject(root, { maxFiles: 2 })
		expect(report.filesScanned).toBe(2)
		expect(report.truncated).toBe(true)
		expect(report.recommendations.some((item) => item.includes("limité"))).toBe(true)
	})

	it("formats a readable report without modifying project files", async () => {
		await writeFile(path.join(root, "README.md"), "# Sample")
		await writeFile(path.join(root, "main.py"), "print('hello')")
		const report = await analyzeProject(root)
		const formatted = formatProjectAnalysisReport(report)
		expect(formatted).toContain("# BF2B DEV AI — Project Intelligence")
		expect(formatted).toContain("Python")
		expect(formatted).toContain("aucun fichier du projet n'a été modifié")
	})
})
