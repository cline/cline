import { readFile, readdir } from "node:fs/promises"
import path from "node:path"

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".py", ".go", ".java", ".php", ".rb", ".rs"])
const IGNORED_DIRECTORIES = new Set([".git", ".hg", ".svn", "node_modules", "dist", "build", "coverage", ".next", ".nuxt", ".turbo", "vendor", ".venv", "venv", "__pycache__", ".pytest_cache"])
const TEST_CONFIG_NAMES = new Set(["vitest.config.ts", "vitest.config.js", "vitest.config.mts", "jest.config.js", "jest.config.ts", "jest.config.cjs", "jest.config.mjs", "playwright.config.ts", "playwright.config.js", "cypress.config.ts", "cypress.config.js", "pytest.ini", "tox.ini", "bunfig.toml"])
const TEST_FILE_PATTERN = /(?:\.test|\.spec|_test)\.[^.]+$/i
const PYTHON_TEST_FILE_PATTERN = /^test_.+\.py$/i
const TEST_DIRECTORY_PATTERN = /(?:^|\/)(?:__tests__|tests?|spec)(?:\/|$)/i
const FIXTURE_DIRECTORY_PATTERN = /(?:^|\/)(?:fixtures?|__snapshots__)(?:\/|$)/i

export interface TestIntelligenceOptions {
	maxFiles?: number
	maxDepth?: number
	maxUnmatchedFiles?: number
}

export interface TestIntelligenceReport {
	projectName: string
	filesScanned: number
	sourceFileCount: number
	testFileCount: number
	testFrameworks: string[]
	testConfigurations: string[]
	testScripts: string[]
	unmatchedSourceFiles: string[]
	unmatchedSourceFilesTotal: number
	truncated: boolean
	limitations: string[]
}

function detectFrameworks(dependencies: Set<string>, scripts: string[], configFiles: string[], testFiles: string[]): string[] {
	const scriptText = scripts.join(" ").toLowerCase()
	const configs = configFiles.join(" ").toLowerCase()
	const frameworks: string[] = []
	const add = (name: string) => { if (!frameworks.includes(name)) frameworks.push(name) }

	if (dependencies.has("vitest") || configs.includes("vitest.config") || scriptText.includes("vitest")) add("Vitest")
	if (dependencies.has("jest") || configs.includes("jest.config") || scriptText.includes("jest")) add("Jest")
	if (dependencies.has("@playwright/test") || dependencies.has("playwright") || configs.includes("playwright.config") || scriptText.includes("playwright")) add("Playwright")
	if (dependencies.has("cypress") || configs.includes("cypress.config") || scriptText.includes("cypress")) add("Cypress")
	if (dependencies.has("mocha") || scriptText.includes("mocha")) add("Mocha")
	if (/bun\s+(?:test|.*run-bun-unit-tests)/i.test(scriptText) || scriptText.includes("bun:test") || dependencies.has("bun-types")) add("Bun Test")
	if (dependencies.has("pytest") || configFiles.some((file) => /(?:pytest\.ini|tox\.ini|pyproject\.toml)$/.test(file)) || scriptText.includes("pytest")) add("pytest")
	if (scriptText.includes("go test") || testFiles.some((file) => /_test\.go$/i.test(file))) add("Go test")
	if (scriptText.includes("cargo test")) add("Rust test")
	if (testFiles.some((file) => /(?:^|\/)test_[^/]+\.py$/i.test(file))) add("pytest")
	if (dependencies.has("jasmine")) add("Jasmine")
	return frameworks.sort()
}

function sourceAliases(file: string): string[] {
	const extension = path.extname(file)
	const withoutExtension = file.slice(0, -extension.length)
	const base = path.basename(withoutExtension)
	return [withoutExtension.toLowerCase(), base.toLowerCase()]
}

function testAliases(file: string): string[] {
	const extension = path.extname(file)
	let withoutExtension = file.slice(0, -extension.length)
	withoutExtension = withoutExtension.replace(/(?:\.(?:test|spec)|_test)$/i, "").replace(/(^|\/)test_([^/]+)$/i, "$1$2")
	const segments = withoutExtension.split("/")
	const aliases = [withoutExtension.toLowerCase(), path.basename(withoutExtension).toLowerCase()]
	const testDirectoryIndex = segments.findIndex((segment) => /^(?:__tests__|tests?|spec)$/i.test(segment))
	if (testDirectoryIndex >= 0) {
		const withoutTestDirectory = [...segments.slice(0, testDirectoryIndex), ...segments.slice(testDirectoryIndex + 1)].join("/")
		aliases.push(withoutTestDirectory.toLowerCase(), path.basename(withoutTestDirectory).toLowerCase())
	}
	return aliases
}

/**
 * Inventories existing tests and estimates source files without a matching test name.
 * This is a bounded, read-only heuristic; it does not execute test commands or measure coverage.
 */
export async function analyzeProjectTests(rootPath: string, options: TestIntelligenceOptions = {}): Promise<TestIntelligenceReport> {
	const root = path.resolve(rootPath)
	const maxFiles = Math.max(1, options.maxFiles ?? 5000)
	const maxDepth = Math.max(0, options.maxDepth ?? 12)
	const maxUnmatchedFiles = Math.max(1, options.maxUnmatchedFiles ?? 50)
	const sourceFiles: string[] = []
	const testFiles: string[] = []
	const testConfigurations = new Set<string>()
	const dependencies = new Set<string>()
	const testScripts: string[] = []
	let filesScanned = 0
	let truncated = false

	const visit = async (directory: string, depth: number): Promise<void> => {
		if (depth > maxDepth || filesScanned >= maxFiles) { truncated = true; return }
		let entries
		try { entries = await readdir(directory, { withFileTypes: true }) } catch { return }
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (filesScanned >= maxFiles) { truncated = true; return }
			if (entry.isSymbolicLink()) continue
			const absolute = path.join(directory, entry.name)
			const relative = path.relative(root, absolute).split(path.sep).join("/")
			if (entry.isDirectory()) {
				if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".cache")) await visit(absolute, depth + 1)
				continue
			}
			if (!entry.isFile()) continue
			filesScanned++
			if (entry.name === "package.json") {
				try {
					const manifest = JSON.parse(await readFile(absolute, "utf8")) as {
						dependencies?: Record<string, string>
						devDependencies?: Record<string, string>
						scripts?: Record<string, string>
					}
					for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) dependencies.add(name)
					for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
						if (/test|spec|coverage|e2e|check/i.test(name) || /(?:vitest|jest|playwright|cypress|mocha|pytest|bun\s+test|go\s+test|cargo\s+test)/i.test(command)) {
							testScripts.push(relative === "package.json" ? name + ": " + command : relative + " → " + name + ": " + command)
						}
					}
				} catch { /* malformed manifests are skipped */ }
			}
			if (TEST_CONFIG_NAMES.has(entry.name) || /(?:^|\/)(?:vitest|jest|playwright|cypress)\.config\.[^/]+$/i.test(relative) || /(?:^|\/)pyproject\.toml$/i.test(relative)) {
				testConfigurations.add(relative)
			}
			if (FIXTURE_DIRECTORY_PATTERN.test(relative)) continue
			if (testConfigurations.has(relative)) continue
			if (!SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
			if (TEST_FILE_PATTERN.test(entry.name) || PYTHON_TEST_FILE_PATTERN.test(entry.name) || (TEST_DIRECTORY_PATTERN.test(relative) && !FIXTURE_DIRECTORY_PATTERN.test(relative))) testFiles.push(relative)
			else if (!/^\.env(?:\.|$)/i.test(entry.name) && !/\.d\.ts$/i.test(entry.name)) sourceFiles.push(relative)
		}
	}

	await visit(root, 0)
	const knownTestAliases = new Set(testFiles.flatMap(testAliases))
	const unmatched = sourceFiles.filter((file) => !sourceAliases(file).some((alias) => knownTestAliases.has(alias))).sort()
	const frameworks = detectFrameworks(dependencies, testScripts, [...testConfigurations], testFiles)

	const limitations = [
		"Les correspondances entre fichiers source et tests reposent sur les noms et conventions de dossiers ; elles peuvent produire des faux positifs ou faux négatifs.",
		"Aucune suite de tests n’est exécutée par cette analyse.",
		"Aucune couverture réelle n’est calculée ; utiliser les rapports du runner de tests pour mesurer la couverture.",
	]
	if (truncated) limitations.push("Le parcours a atteint une limite de profondeur ou de nombre de fichiers ; l’inventaire est incomplet.")

	return {
		projectName: path.basename(root),
		filesScanned,
		sourceFileCount: sourceFiles.length,
		testFileCount: testFiles.length,
		testFrameworks: frameworks,
		testConfigurations: [...testConfigurations].sort(),
		testScripts: [...new Set(testScripts)].sort(),
		unmatchedSourceFiles: unmatched.slice(0, maxUnmatchedFiles),
		unmatchedSourceFilesTotal: unmatched.length,
		truncated,
		limitations,
	}
}

export function formatTestIntelligenceReport(report: TestIntelligenceReport): string {
	return [
		"# BF2B DEV AI — Test Intelligence & TDD",
		"",
		"Projet : " + report.projectName,
		"Fichiers parcourus : " + report.filesScanned,
		"Fichiers source : " + report.sourceFileCount,
		"Fichiers de test détectés : " + report.testFileCount,
		"Analyse tronquée : " + (report.truncated ? "oui" : "non"),
		"",
		"## Frameworks de test détectés",
		...(report.testFrameworks.length ? report.testFrameworks.map((item) => "- " + item) : ["- Aucun framework reconnu avec certitude"]),
		"",
		"## Configurations de test",
		...(report.testConfigurations.length ? report.testConfigurations.map((item) => "- " + item) : ["- Aucune configuration reconnue"]),
		"",
		"## Scripts de test",
		...(report.testScripts.length ? report.testScripts.map((item) => "- " + item) : ["- Aucun script de test reconnu"]),
		"",
		"## Fichiers source sans test correspondant détecté",
		"Nombre estimé : " + report.unmatchedSourceFilesTotal,
		...(report.unmatchedSourceFiles.length ? report.unmatchedSourceFiles.map((item) => "- " + item) : ["- Aucun fichier non associé selon les conventions reconnues."]),
		"",
		"## Limites",
		...report.limitations.map((item) => "- " + item),
		"",
		"_Inventaire statique en lecture seule : aucun test n’a été exécuté et aucun fichier n’a été modifié._",
	].join("\n")
}
