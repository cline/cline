import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".py", ".go", ".java", ".php", ".rb", ".sh"])
const IGNORED_DIRECTORIES = new Set([".git", ".hg", ".svn", "node_modules", "dist", "build", "coverage", ".next", ".nuxt", ".turbo", "vendor", ".venv", "venv", "__pycache__"])
const RULES = [
	{ id: "BF2B-TODO", severity: "info" as const, pattern: /\b(TODO|FIXME|HACK)\b/i, recommendation: "Examiner le commentaire et créer une tâche si le travail reste nécessaire.", confidence: "high" as const },
	{ id: "BF2B-DEBUG-LOG", severity: "low" as const, pattern: /\bconsole\.(?:log|debug|info)\s*\(/, recommendation: "Vérifier si cette sortie de débogage doit être conservée ou remplacée par un logger adapté.", confidence: "high" as const },
	{ id: "BF2B-TS-ANY", severity: "low" as const, pattern: /:\s*any\b|\bas\s+any\b|<any>/, recommendation: "Envisager un type explicite pour renforcer la vérification statique.", confidence: "medium" as const },
	{ id: "BF2B-TS-SUPPRESSION", severity: "medium" as const, pattern: /@ts-(?:ignore|nocheck)\b/, recommendation: "Documenter la raison et préférer une correction de type ciblée.", confidence: "high" as const },
	{ id: "BF2B-DYNAMIC-CODE", severity: "high" as const, pattern: /\beval\s*\(|\bnew\s+Function\s*\(/, recommendation: "Éviter l’exécution dynamique de chaînes ; privilégier des fonctions et des chemins de données explicites.", confidence: "medium" as const },
	{ id: "BF2B-SHELL-EXEC", severity: "medium" as const, pattern: /\b(?:exec|execSync|spawn|spawnSync)\s*\(/, recommendation: "Vérifier la validation des entrées, les arguments transmis et le besoin éventuel d’un shell.", confidence: "low" as const },
]
const SECRET_PATTERN = /\b(api[_-]?key|access[_-]?token|secret|password|passwd|client[_-]?secret)\b\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/i

export interface CodeDiagnosticOptions { maxFiles?: number; maxDepth?: number; maxFileBytes?: number }
export interface CodeDiagnosticFinding {
	ruleId: string
	severity: "critical" | "high" | "medium" | "low" | "info"
	file: string
	line: number
	evidence: string
	recommendation: string
	confidence: "high" | "medium" | "low"
}
export interface CodeDiagnosticReport {
	filesScanned: number
	findings: CodeDiagnosticFinding[]
	truncated: boolean
	counts: Record<CodeDiagnosticFinding["severity"], number>
}

/** Read-only heuristic diagnostics. Never returns matched credential values. */
export async function diagnoseProjectCode(rootPath: string, options: CodeDiagnosticOptions = {}): Promise<CodeDiagnosticReport> {
	const root = path.resolve(rootPath)
	const maxFiles = Math.max(1, options.maxFiles ?? 2000)
	const maxDepth = Math.max(0, options.maxDepth ?? 12)
	const maxFileBytes = Math.max(1024, options.maxFileBytes ?? 256000)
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
				if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".cache") && entry.name !== ".env") await visit(absolute, depth + 1)
			} else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) && !/^\.env(?:\.|$)/i.test(entry.name)) {
				files.push(path.relative(root, absolute).split(path.sep).join("/"))
			}
		}
	}
	await visit(root, 0)
	const findings: CodeDiagnosticFinding[] = []
	for (const file of files.sort()) {
		const absolute = path.join(root, file)
		try {
			if ((await stat(absolute)).size > maxFileBytes) { truncated = true; continue }
			const content = await readFile(absolute, "utf8")
			const lines = content.split(/\r?\n/)
			for (let index = 0; index < lines.length; index++) {
				const line = lines[index]
				const secret = SECRET_PATTERN.exec(line)
				if (secret) findings.push({
					ruleId: "BF2B-POSSIBLE-SECRET", severity: "high", file, line: index + 1,
					evidence: secret[1] + "=[VALEUR MASQUÉE]", recommendation: "Retirer le secret du code, le faire tourner s’il est réel et utiliser un gestionnaire de secrets ou une variable d’environnement.",
					confidence: "low",
				})
				for (const rule of RULES) {
					if (rule.pattern.test(line)) findings.push({
						ruleId: rule.id, severity: rule.severity, file, line: index + 1,
						evidence: line.replace(SECRET_PATTERN, (_match, key: string) => key + "=[VALEUR MASQUÉE]").trim().slice(0, 180), recommendation: rule.recommendation, confidence: rule.confidence,
					})
				}
			}
		} catch { /* unreadable files are skipped without interrupting the scan */ }
	}
	const counts: CodeDiagnosticReport["counts"] = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
	for (const finding of findings) counts[finding.severity]++
	return { filesScanned: files.length, findings, truncated, counts }
}

export function formatCodeDiagnosticReport(report: CodeDiagnosticReport): string {
	return [
		"## BF2B Code Diagnostic",
		"Fichiers analysés : " + report.filesScanned,
		"Constats : " + report.findings.length,
		"Gravité — critique : " + report.counts.critical + " | élevée : " + report.counts.high + " | moyenne : " + report.counts.medium + " | faible : " + report.counts.low + " | info : " + report.counts.info,
		"Analyse limitée : " + (report.truncated ? "oui" : "non"),
		"",
		"Note : analyse heuristique en lecture seule ; elle ne remplace ni le compilateur, ni ESLint, ni un audit de sécurité spécialisé.",
		"",
		...(report.findings.length ? report.findings.map((item) => "[" + item.severity.toUpperCase() + "] " + item.ruleId + " — " + item.file + ":" + item.line + "\n  Indice : " + item.evidence + "\n  Confiance : " + item.confidence + "\n  Recommandation : " + item.recommendation) : ["Aucun motif surveillé détecté."]),
	].join("\n")
}
