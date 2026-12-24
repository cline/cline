import type { CodeDiagnosticFinding, CodeDiagnosticReport } from "./CodeDiagnostic"

export type DiagnosticPriority = "P0" | "P1" | "P2" | "P3"

export interface PrioritizedCodeFinding extends CodeDiagnosticFinding {
	priority: DiagnosticPriority
	cause: string
	impact: string
}

export interface IntelligentDiagnosticReport {
	filesScanned: number
	truncated: boolean
	qualityScore: number
	riskLevel: "critical" | "high" | "moderate" | "low"
	findings: PrioritizedCodeFinding[]
	priorityCounts: Record<DiagnosticPriority, number>
	limitations: string
}

const PRIORITY_RANK: Record<DiagnosticPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 }
const SEVERITY_POINTS: Record<CodeDiagnosticFinding["severity"], number> = {
	critical: 25, high: 12, medium: 6, low: 2, info: 0,
}

function getCause(ruleId: string): string {
	switch (ruleId) {
		case "BF2B-POSSIBLE-SECRET": return "Une valeur ressemblant à un identifiant sensible pourrait être stockée directement dans le code."
		case "BF2B-DYNAMIC-CODE": return "Le programme semble construire ou exécuter du code à partir de chaînes."
		case "BF2B-SHELL-EXEC": return "Le code semble déléguer une opération à un processus externe."
		case "BF2B-TS-SUPPRESSION": return "Une directive désactive localement ou globalement une vérification TypeScript."
		case "BF2B-TS-ANY": return "Un type permissif réduit la précision de la vérification statique."
		case "BF2B-DEBUG-LOG": return "Une sortie de diagnostic peut rester active dans le code applicatif."
		case "BF2B-TODO": return "Un commentaire signale un travail potentiellement inachevé."
		default: return "Le motif détecté mérite une revue manuelle."
	}
}

function getImpact(severity: CodeDiagnosticFinding["severity"]): string {
	switch (severity) {
		case "critical": return "Impact potentiel majeur ; vérifier immédiatement le contexte et l'exposition."
		case "high": return "Risque important possible pour la sécurité ou la fiabilité."
		case "medium": return "Peut fragiliser la fiabilité, la maintenabilité ou le contrôle des entrées."
		case "low": return "Dette technique ou risque limité à confirmer."
		default: return "Information de maintenance, sans risque direct établi."
	}
}

function getPriority(severity: CodeDiagnosticFinding["severity"], confidence: CodeDiagnosticFinding["confidence"]): DiagnosticPriority {
	const base: DiagnosticPriority = severity === "critical" ? "P0"
		: severity === "high" ? "P1"
			: severity === "medium" ? "P2" : "P3"
		if (confidence !== "low" || base === "P3") return base
		return base === "P0" ? "P1" : base === "P1" ? "P2" : "P3"
}

/** Adds deterministic triage metadata; it does not modify files or execute project code. */
export function prioritizeCodeDiagnostic(report: CodeDiagnosticReport): IntelligentDiagnosticReport {
	const findings = report.findings.map((finding) => ({
		...finding,
		priority: getPriority(finding.severity, finding.confidence),
		cause: getCause(finding.ruleId),
		impact: getImpact(finding.severity),
	})).sort((a, b) =>
		PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
		|| (a.confidence === b.confidence ? 0 : a.confidence === "high" ? -1 : b.confidence === "high" ? 1 : a.confidence === "medium" ? -1 : 1)
		|| a.file.localeCompare(b.file)
		|| a.line - b.line,
	)
	const priorityCounts: Record<DiagnosticPriority, number> = { P0: 0, P1: 0, P2: 0, P3: 0 }
	for (const finding of findings) priorityCounts[finding.priority]++
	const weightedRisk = Math.min(100, Math.round(report.findings.reduce((total, finding) => {
		const confidenceFactor = finding.confidence === "high" ? 1 : finding.confidence === "medium" ? 0.75 : 0.5
		return total + SEVERITY_POINTS[finding.severity] * confidenceFactor
	}, 0)))
	const qualityScore = 100 - weightedRisk
	const riskLevel = weightedRisk >= 60 ? "critical" : weightedRisk >= 30 ? "high" : weightedRisk >= 10 ? "moderate" : "low"
	return {
		filesScanned: report.filesScanned,
		truncated: report.truncated,
		qualityScore,
		riskLevel,
		findings,
		priorityCounts,
		limitations: "Score indicatif fondé sur des heuristiques et la confiance des règles ; il ne constitue ni une mesure certifiée de qualité ni un audit de sécurité.",
	}
}

export function formatIntelligentDiagnosticReport(report: IntelligentDiagnosticReport): string {
	return [
		"## BF2B Intelligent Diagnostic & Risk Prioritization",
		"Indice qualité indicatif : " + report.qualityScore + "/100 | Niveau de risque estimé : " + report.riskLevel.toUpperCase(),
		"Priorités : P0 " + report.priorityCounts.P0 + " | P1 " + report.priorityCounts.P1 + " | P2 " + report.priorityCounts.P2 + " | P3 " + report.priorityCounts.P3,
		"Fichiers analysés : " + report.filesScanned + " | Analyse limitée : " + (report.truncated ? "oui" : "non"),
		"",
		...(report.findings.length ? report.findings.map((item) => "[" + item.priority + " / " + item.severity.toUpperCase() + "] " + item.ruleId + " — " + item.file + ":" + item.line + "\n  Cause probable : " + item.cause + "\n  Impact à vérifier : " + item.impact + "\n  Indice : " + item.evidence + "\n  Confiance : " + item.confidence + "\n  Action suggérée : " + item.recommendation) : ["Aucun motif surveillé détecté."]),
		"",
		"Plan de traitement : commencer par P0, puis P1 ; confirmer chaque constat dans son contexte avant toute modification.",
		"Limites : " + report.limitations,
		"Mode lecture seule : aucun fichier modifié et aucune commande du projet exécutée.",
	].join("\n")
}
