import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"]
const IGNORED_DIRECTORIES = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".nuxt", ".turbo", "vendor"])
const IMPORT_PATTERN = /(?:\\bimport\\s+(?:[\\s\\S]*?\\s+from\\s+)?|\\bexport\\s+[\\s\\S]*?\\s+from\\s+|\\bimport\\s*\\()\\s*["']([^"']+)["']|\\brequire\\s*\\(\\s*["']([^"']+)["']\\s*\\)/g

export interface ProjectArchitectureOptions { maxFiles?: number; maxDepth?: number; maxFileBytes?: number }
export interface ArchitectureNode { id: string; file: string }
export interface ArchitectureEdge { from: string; to: string; imports: string }
export interface ProjectArchitectureReport {
	filesAnalyzed: number
	localImports: number
	externalImports: number
	unresolvedLocalImports: number
	truncated: boolean
	nodes: ArchitectureNode[]
	edges: ArchitectureEdge[]
	externalPackages: string[]
	unresolvedImports: Array<{ file: string; specifier: string }>
	mermaid: string
}

function isSourceFile(file: string): boolean {
	return SOURCE_EXTENSIONS.includes(path.extname(file).toLowerCase())
}
function resolveLocalImport(importer: string, specifier: string, knownFiles: Set<string>): string | undefined {
	const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier))
	const candidates = [base, ...SOURCE_EXTENSIONS.map((extension) => base + extension),
		...SOURCE_EXTENSIONS.map((extension) => path.posix.join(base, "index" + extension))]
	return candidates.find((candidate) => knownFiles.has(candidate))
}
function escapeMermaidLabel(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "'").replace(/[<>]/g, "")
}

/** Builds a bounded, read-only graph of relative source imports. */
export async function analyzeProjectArchitecture(rootPath: string, options: ProjectArchitectureOptions = {}): Promise<ProjectArchitectureReport> {
	const root = path.resolve(rootPath)
	const maxFiles = Math.max(1, options.maxFiles ?? 2000)
	const maxDepth = Math.max(0, options.maxDepth ?? 12)
	const maxFileBytes = Math.max(1024, options.maxFileBytes ?? 512000)
	const files: string[] = []
	let truncated = false

	const visit = async (directory: string, depth: number): Promise<void> => {
		if (depth > maxDepth || files.length >= maxFiles) { truncated = true; return }
		let entries
		try { entries = await readdir(directory, { withFileTypes: true }) } catch { return }
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (files.length >= maxFiles) { truncated = true; return }
			if (entry.isSymbolicLink()) continue
			const absolute = path.join(directory, entry.name)
			if (entry.isDirectory()) {
				if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".cache")) await visit(absolute, depth + 1)
			} else if (entry.isFile() && isSourceFile(entry.name)) {
				files.push(path.relative(root, absolute).split(path.sep).join("/"))
			}
		}
	}
	await visit(root, 0)
	files.sort()
	const knownFiles = new Set(files)
	const nodes = files.map((file, index) => ({ id: "n" + index, file }))
	const nodeIds = new Map(nodes.map((node) => [node.file, node.id]))
	const edgeCounts = new Map<string, number>()
	const externalPackages = new Set<string>()
	const unresolvedImports: Array<{ file: string; specifier: string }> = []

	for (const file of files) {
		const absolute = path.join(root, file)
		let content: string
		try {
			if ((await stat(absolute)).size > maxFileBytes) { truncated = true; continue }
			content = await readFile(absolute, "utf8")
		} catch { continue }
		IMPORT_PATTERN.lastIndex = 0
		for (const match of content.matchAll(IMPORT_PATTERN)) {
			const specifier = match[1] ?? match[2]
			if (!specifier) continue
			if (specifier.startsWith(".")) {
				const target = resolveLocalImport(file, specifier, knownFiles)
				if (!target) { unresolvedImports.push({ file, specifier }); continue }
				const key = file + "::" + target
				edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
			} else if (!specifier.startsWith("/") && !specifier.startsWith("#")) {
				externalPackages.add(specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0])
			}
		}
	}
	const edges = [...edgeCounts.entries()].map(([key, imports]) => {
		const [fromFile, toFile] = key.split("::")
		return { from: nodeIds.get(fromFile)!, to: nodeIds.get(toFile)!, imports: String(imports) }
	}).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
	const mermaidLines = ["flowchart TD"]
	for (const node of nodes) mermaidLines.push("  " + node.id + '["' + escapeMermaidLabel(node.file) + '"]')
	for (const edge of edges) mermaidLines.push("  " + edge.from + " --> " + edge.to)
	if (!nodes.length) mermaidLines.push('  empty["Aucun fichier source détecté"]')
	return {
		filesAnalyzed: nodes.length,
		localImports: edges.reduce((total, edge) => total + Number(edge.imports), 0),
		externalImports: externalPackages.size,
		unresolvedLocalImports: unresolvedImports.length,
		truncated, nodes, edges, externalPackages: [...externalPackages].sort(), unresolvedImports,
		mermaid: mermaidLines.join("\n"),
	}
}

export function formatProjectArchitectureReport(report: ProjectArchitectureReport): string {
	return [
		"## Cartographie de l’architecture",
		"Fichiers source analysés : " + report.filesAnalyzed,
		"Relations d’import locales : " + report.localImports,
		"Paquets externes distincts : " + report.externalImports,
		"Imports locaux non résolus : " + report.unresolvedLocalImports,
		"Analyse limitée : " + (report.truncated ? "oui" : "non"),
		"",
		"### Paquets externes",
		...(report.externalPackages.length ? report.externalPackages.map((item) => "- " + item) : ["- Aucun détecté"]),
		"",
		"### Imports locaux non résolus",
		...(report.unresolvedImports.length ? report.unresolvedImports.map((item) => "- " + item.file + " -> " + item.specifier) : ["- Aucun"]),
		"",
		"### Diagramme Mermaid",
		"\x60\x60\x60mermaid",
		report.mermaid,
		"\x60\x60\x60",
	].join("\n")
}
