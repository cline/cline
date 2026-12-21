import { lstat, readFile } from "node:fs/promises"
import path from "node:path"

export interface CoverageMetric {
	covered: number
	total: number
	percentage: number | null
}

export interface CoverageFileSummary {
	file: string
	lines: CoverageMetric
	statements: CoverageMetric
	functions: CoverageMetric
	branches: CoverageMetric
	uncoveredLines: number[]
}

export interface ProjectCoverageReport {
	projectName: string
	format: "lcov" | "istanbul-json" | "none"
	reportFile: string | null
	files: CoverageFileSummary[]
	lines: CoverageMetric
	statements: CoverageMetric
	functions: CoverageMetric
	branches: CoverageMetric
	uncoveredFiles: string[]
	limitations: string[]
}

export interface ProjectCoverageOptions {
	reportPaths?: string[]
	maxReportBytes?: number
}

interface MutableMetric {
	covered: number
	total: number
}

interface MutableFile {
	file: string
	lines: MutableMetric
	statements: MutableMetric
	functions: MutableMetric
	branches: MutableMetric
	uncoveredLines: Set<number>
}

function metric(covered: number, total: number): CoverageMetric {
	const safeTotal = Math.max(0, total)
	const safeCovered = Math.max(0, Math.min(safeTotal, covered))
	return {
		covered: safeCovered,
		total: safeTotal,
		percentage: safeTotal === 0 ? null : Math.round((safeCovered / safeTotal) * 10000) / 100,
	}
}

function emptyMetric(): MutableMetric {
	return { covered: 0, total: 0 }
}

function toMetric(value: MutableMetric): CoverageMetric {
	return metric(value.covered, value.total)
}

function projectRelativeFile(root: string, sourceFile: string): string | null {
	if (!sourceFile.trim()) return null
	const resolved = path.isAbsolute(sourceFile) ? path.resolve(sourceFile) : path.resolve(root, sourceFile)
	const relative = path.relative(root, resolved)
	if (!relative || relative === "." || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return null
	return relative.split(path.sep).join("/")
}

function parseLcov(content: string, root: string): CoverageFileSummary[] {
	const files = new Map<string, MutableFile>()
	let current: { file: string; lines: Map<number, number>; lineMetric?: MutableMetric; statements: MutableMetric; functions: MutableMetric; branches: MutableMetric } | null = null

	const finish = () => {
		if (!current) return
		const lineValues = [...current.lines.entries()]
		const lines = current.lineMetric ?? {
			covered: lineValues.filter(([, count]) => count > 0).length,
			total: lineValues.length,
		}
		const summary: MutableFile = {
			file: current.file,
			lines,
			statements: current.statements,
			functions: current.functions,
			branches: current.branches,
			uncoveredLines: new Set(lineValues.filter(([, count]) => count === 0).map(([line]) => line)),
		}
		const previous = files.get(summary.file)
		if (previous) {
			previous.lines.covered += summary.lines.covered
			previous.lines.total += summary.lines.total
			previous.statements.covered += summary.statements.covered
			previous.statements.total += summary.statements.total
			previous.functions.covered += summary.functions.covered
			previous.functions.total += summary.functions.total
			previous.branches.covered += summary.branches.covered
			previous.branches.total += summary.branches.total
			for (const line of summary.uncoveredLines) previous.uncoveredLines.add(line)
		} else {
			files.set(summary.file, summary)
		}
		current = null
	}

	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (line.startsWith("SF:")) {
			finish()
			const relative = projectRelativeFile(root, line.slice(3))
			if (!relative) continue
			current = { file: relative, lines: new Map(), statements: emptyMetric(), functions: emptyMetric(), branches: emptyMetric() }
			continue
		}
		if (!current) continue
		if (line.startsWith("DA:")) {
			const match = /^DA:(\d+),(\d+)/.exec(line)
			if (match) current.lines.set(Number(match[1]), Number(match[2]))
		} else if (line.startsWith("LF:")) {
			current.lineMetric ??= { covered: 0, total: Number(line.slice(3)) || 0 }
			current.lineMetric.total = Number(line.slice(3)) || 0
		} else if (line.startsWith("LH:")) {
			current.lineMetric ??= emptyMetric()
			current.lineMetric.covered = Number(line.slice(3)) || 0
		} else if (line.startsWith("FNF:")) {
			current.functions.total = Number(line.slice(4)) || 0
		} else if (line.startsWith("FNH:")) {
			current.functions.covered = Number(line.slice(4)) || 0
		} else if (line.startsWith("BRF:")) {
			current.branches.total = Number(line.slice(4)) || 0
		} else if (line.startsWith("BRH:")) {
			current.branches.covered = Number(line.slice(4)) || 0
		} else if (line.startsWith("end_of_record")) {
			finish()
		}
	}
	finish()
	return [...files.values()].map((item) => ({
		file: item.file,
		lines: toMetric(item.lines),
		statements: toMetric(item.statements),
		functions: toMetric(item.functions),
		branches: toMetric(item.branches),
		uncoveredLines: [...item.uncoveredLines].sort((a, b) => a - b),
	})).sort((a, b) => a.file.localeCompare(b.file))
}

function numericValues(value: unknown): number[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) return []
	return Object.values(value as Record<string, unknown>).flatMap((item) => {
		if (typeof item === "number" && Number.isFinite(item)) return [item]
		if (Array.isArray(item)) return item.filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry))
		return []
	})
}

function parseIstanbul(content: string, root: string): CoverageFileSummary[] {
	const parsed: unknown = JSON.parse(content)
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Istanbul coverage JSON")
	const summaries: CoverageFileSummary[] = []
	for (const [sourceFile, raw] of Object.entries(parsed as Record<string, unknown>)) {
		const relative = projectRelativeFile(root, sourceFile)
		if (!relative || !raw || typeof raw !== "object") continue
		const record = raw as Record<string, unknown>
		const statements = numericValues(record.s)
		const functions = numericValues(record.f)
		const branches = numericValues(record.b)
		const statementMap = record.statementMap && typeof record.statementMap === "object" ? record.statementMap as Record<string, unknown> : {}
		const lineCounts = new Map<number, boolean>()
		for (const [id, count] of Object.entries(record.s && typeof record.s === "object" ? record.s as Record<string, unknown> : {})) {
			const location = statementMap[id]
			if (!location || typeof location !== "object") continue
			const start = (location as { start?: { line?: unknown } }).start
			if (typeof start?.line !== "number" || !Number.isInteger(start.line) || start.line < 1) continue
			lineCounts.set(start.line, (lineCounts.get(start.line) ?? false) || (typeof count === "number" && count > 0))
		}
		const uncoveredLines = [...lineCounts.entries()].filter(([, covered]) => !covered).map(([line]) => line).sort((a, b) => a - b)
		summaries.push({
			file: relative,
			lines: metric([...lineCounts.values()].filter(Boolean).length, lineCounts.size),
			statements: metric(statements.filter((count) => count > 0).length, statements.length),
			functions: metric(functions.filter((count) => count > 0).length, functions.length),
			branches: metric(branches.filter((count) => count > 0).length, branches.length),
			uncoveredLines,
		})
	}
	return summaries.sort((a, b) => a.file.localeCompare(b.file))
}

function aggregate(files: CoverageFileSummary[], key: "lines" | "statements" | "functions" | "branches"): CoverageMetric {
	return metric(
		files.reduce((sum, file) => sum + file[key].covered, 0),
		files.reduce((sum, file) => sum + file[key].total, 0),
	)
}

/**
 * Reads existing LCOV or Istanbul coverage artifacts only. It never runs tests,
 * invokes project scripts, or modifies project files.
 */
export async function analyzeProjectCoverage(rootPath: string, options: ProjectCoverageOptions = {}): Promise<ProjectCoverageReport> {
	const root = path.resolve(rootPath)
	const maxReportBytes = Math.max(1024, options.maxReportBytes ?? 5 * 1024 * 1024)
	const candidates = options.reportPaths ?? [
		"coverage/lcov.info",
		"lcov.info",
		"coverage/coverage-final.json",
		"coverage-final.json",
	]
	const limitations = [
		"Seuls les rapports LCOV et Istanbul JSON existants sont pris en charge.",
		"Les métriques reflètent le dernier rapport disponible ; elles ne garantissent pas que celui-ci correspond au code actuel.",
		"Aucun test, script ou commande du projet n'est exécuté et aucun fichier n'est modifié.",
	]
	for (const candidate of candidates) {
		const relativeCandidate = projectRelativeFile(root, candidate)
		if (!relativeCandidate) continue
		const absolute = path.resolve(root, relativeCandidate)
		try {
			const info = await lstat(absolute)
			if (!info.isFile() || info.isSymbolicLink() || info.size > maxReportBytes || info.size === 0) continue
			const content = await readFile(absolute, "utf8")
			const isLcov = path.basename(absolute).toLowerCase() === "lcov.info" || content.includes("SF:")
			const files = isLcov ? parseLcov(content, root) : parseIstanbul(content, root)
			if (files.length === 0) continue
			return {
				projectName: path.basename(root),
				format: isLcov ? "lcov" : "istanbul-json",
				reportFile: relativeCandidate,
				files,
				lines: aggregate(files, "lines"),
				statements: aggregate(files, "statements"),
				functions: aggregate(files, "functions"),
				branches: aggregate(files, "branches"),
				uncoveredFiles: files.filter((file) => file.lines.total > 0 && file.lines.covered === 0).map((file) => file.file),
				limitations,
			}
		} catch {
			// Missing, unreadable or malformed candidate reports are skipped.
		}
	}
	return {
		projectName: path.basename(root),
		format: "none",
		reportFile: null,
		files: [],
		lines: metric(0, 0),
		statements: metric(0, 0),
		functions: metric(0, 0),
		branches: metric(0, 0),
		uncoveredFiles: [],
		limitations: [...limitations, "Aucun rapport de couverture compatible n'a été trouvé dans les emplacements configurés."],
	}
}

function formatMetric(label: string, value: CoverageMetric): string {
	return label + " : " + (value.percentage === null ? "non disponible" : value.percentage + "%") + " (" + value.covered + "/" + value.total + ")"
}

export function formatProjectCoverageReport(report: ProjectCoverageReport): string {
	if (report.format === "none") {
		return [
			"# BF2B DEV AI — Test Coverage Intelligence",
			"",
			"Projet : " + report.projectName,
			"Aucun rapport de couverture compatible détecté.",
			"",
			"Formats pris en charge : LCOV et Istanbul JSON.",
			"",
			"## Limites",
			...report.limitations.map((item) => "- " + item),
		].join("\n")
	}
	return [
		"# BF2B DEV AI — Test Coverage Intelligence",
		"",
		"Projet : " + report.projectName,
		"Rapport : " + report.reportFile,
		"Format : " + report.format,
		"",
		"## Couverture agrégée",
		formatMetric("Lignes", report.lines),
		formatMetric("Instructions", report.statements),
		formatMetric("Fonctions", report.functions),
		formatMetric("Branches", report.branches),
		"",
		"## Fichiers sans ligne couverte",
		...(report.uncoveredFiles.length ? report.uncoveredFiles.map((file) => "- " + file) : ["- Aucun fichier entièrement non couvert détecté."]),
		"",
		"## Détail par fichier",
		...report.files.map((file) => "- " + file.file + " — lignes " + (file.lines.percentage === null ? "N/D" : file.lines.percentage + "%") + (file.uncoveredLines.length ? " — lignes non couvertes : " + file.uncoveredLines.join(", ") : "")),
		"",
		"## Limites",
		...report.limitations.map((item) => "- " + item),
	].join("\n")
}
