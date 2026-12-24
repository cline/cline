import type { ProjectAnalysisReport } from "./ProjectIntelligence"
import type { ProjectArchitectureReport } from "./ProjectArchitecture"
import type { IntelligentDiagnosticReport } from "./CodeDiagnosticPrioritizer"

export interface DevelopmentPlanningInput {
	request: string
	project: ProjectAnalysisReport
	architecture: ProjectArchitectureReport
	diagnostics: IntelligentDiagnosticReport
}

export interface DevelopmentPlanStep {
	id: string
	title: string
	description: string
	filesToInspect: string[]
	validation: string[]
}

export interface DevelopmentPlanRisk {
	level: "high" | "medium" | "low"
	title: string
	detail: string
	mitigation: string
}

export interface DevelopmentPlan {
	request: string
	projectName: string
	objective: string
	contextSummary: string[]
	filesToInspectFirst: string[]
	steps: DevelopmentPlanStep[]
	risks: DevelopmentPlanRisk[]
	testStrategy: string[]
	acceptanceCriteria: string[]
	humanApprovalRequired: true
	limitations: string[]
}

const MAX_REQUEST_LENGTH = 2000
const MAX_FILES_TO_INSPECT = 12

function unique(values: string[]): string[] {
	return [...new Set(values.filter(Boolean))]
}

/**
 * Builds a deterministic development plan from BF2B analysis reports.
 * This function is read-only: it does not edit files, execute commands, or call an AI model.
 */
export function createDevelopmentPlan(input: DevelopmentPlanningInput): DevelopmentPlan {
	const request = input.request.trim().replace(/\s+/g, " ").slice(0, MAX_REQUEST_LENGTH)
	const findings = input.diagnostics.findings
	const highPriorityFindings = findings.filter((finding) => finding.priority === "P0" || finding.priority === "P1")
	const filesToInspectFirst = unique([
		...highPriorityFindings.map((finding) => finding.file),
		...input.architecture.unresolvedImports.map((item) => item.file),
		...findings.slice(0, 5).map((finding) => finding.file),
	]).slice(0, MAX_FILES_TO_INSPECT)

	const contextSummary = [
		`Projet : ${input.project.projectName}`,
		`Fichiers analysés : ${input.project.filesScanned}${input.project.truncated ? " (analyse tronquée)" : ""}`,
		`Langages : ${input.project.languages.map((item) => item.name).join(", ") || "non identifiés"}`,
		`Frameworks : ${input.project.frameworks.join(", ") || "non identifiés"}`,
		`Architecture : ${input.architecture.filesAnalyzed} fichiers source, ${input.architecture.localImports} imports locaux et ${input.architecture.unresolvedLocalImports} imports non résolus`,
		`Diagnostic : ${findings.length} constats, ${highPriorityFindings.length} priorité(s) P0/P1`,
	]

	const risks: DevelopmentPlanRisk[] = []
	if (input.project.truncated || input.architecture.truncated || input.diagnostics.truncated) {
		risks.push({
			level: "medium",
			title: "Contexte incomplet",
			detail: "Au moins une analyse a atteint ses limites de parcours ou de taille.",
			mitigation: "Inspecter les zones non couvertes avant de figer le périmètre et les estimations.",
		})
	}
	if (highPriorityFindings.length) {
		risks.push({
			level: "high",
			title: "Constats prioritaires à confirmer",
			detail: `${highPriorityFindings.length} constat(s) P0/P1 sont présents dans le diagnostic heuristique.`,
			mitigation: "Vérifier chaque constat dans son contexte réel avant de le traiter ; ne pas considérer une heuristique comme une vulnérabilité confirmée.",
		})
	}
	if (input.architecture.unresolvedLocalImports > 0) {
		risks.push({
			level: "medium",
			title: "Imports locaux non résolus",
			detail: "Certains chemins d'import relatifs n'ont pas été reliés au graphe d'architecture.",
			mitigation: "Vérifier les alias, extensions, chemins générés et configurations de résolution du projet.",
		})
	}
	if (!risks.length) {
		risks.push({
			level: "low",
			title: "Aucun risque structurel signalé par les analyses",
			detail: "Les rapports fournis ne signalent pas de risque prioritaire particulier.",
			mitigation: "Confirmer malgré tout les hypothèses en lisant le code concerné.",
		})
	}

	const steps: DevelopmentPlanStep[] = [
		{
			id: "understand",
			title: "Comprendre et cadrer la demande",
			description: "Reformuler le résultat attendu, identifier les contraintes fonctionnelles et techniques, et relever les ambiguïtés.",
			filesToInspect: [],
			validation: ["Objectif et périmètre explicitement définis", "Critères d'acceptation vérifiables"],
		},
		{
			id: "inspect",
			title: "Inspecter le code concerné",
			description: "Lire les points d'entrée, modules liés, configurations et tests avant toute proposition de changement.",
			filesToInspect: filesToInspectFirst,
			validation: ["Dépendances et flux concernés identifiés", "Constats heuristiques confirmés ou écartés dans leur contexte"],
		},
		{
			id: "design",
			title: "Établir une solution technique",
			description: "Définir les changements minimaux, les contrats d'API, les cas limites et les risques de régression.",
			filesToInspect: [],
			validation: ["Solution cohérente avec l'architecture existante", "Aucun doublon de fonctionnalité identifié"],
		},
		{
			id: "implement",
			title: "Implémenter par petites unités",
			description: "Après validation humaine du plan, réaliser des changements ciblés et conserver la compatibilité avec l'existant.",
			filesToInspect: [],
			validation: ["Diff limité au périmètre approuvé", "Aucune modification non demandée"],
		},
		{
			id: "verify",
			title: "Vérifier et documenter",
			description: "Exécuter les tests adaptés, les vérifications statiques et la CI ; documenter les limites restantes.",
			filesToInspect: [],
			validation: ["Tests pertinents réussis", "Typecheck et lint réussis si applicables", "Résultat CI vérifié sur le commit final"],
		},
	]

	return {
		request,
		projectName: input.project.projectName,
		objective: request || "Demande à préciser avant toute implémentation.",
		contextSummary,
		filesToInspectFirst,
		steps,
		risks,
		testStrategy: [
			"Identifier les tests unitaires existants pour les modules touchés.",
			"Ajouter des tests pour le comportement nominal, les cas limites et les erreurs.",
			"Exécuter les tests ciblés, puis les contrôles globaux adaptés au dépôt.",
			"Vérifier la CI sur le commit exact avant de déclarer le travail terminé.",
		],
		acceptanceCriteria: [
			"Le résultat répond à la demande et respecte les contraintes explicites.",
			"Les changements restent limités au périmètre validé.",
			"Les tests et contrôles pertinents passent sans régression connue.",
			"La documentation et les limites sont mises à jour si nécessaire.",
		],
		humanApprovalRequired: true,
		limitations: [
			"Le plan est déterministe et fondé uniquement sur les rapports fournis ; il ne comprend pas automatiquement la sémantique complète du code.",
			"Les fichiers proposés sont des pistes d'inspection, pas une liste exhaustive des fichiers à modifier.",
			"Aucune modification de fichier, commande, installation ou exécution du projet n'est effectuée par ce moteur.",
			"Les constats et scores en entrée restent heuristiques et doivent être vérifiés manuellement.",
		],
	}
}

export function formatDevelopmentPlan(plan: DevelopmentPlan): string {
	return [
		"# BF2B DEV AI — Development Plan",
		"",
		"Projet : " + plan.projectName,
		"Objectif : " + plan.objective,
		"",
		"## Contexte",
		...plan.contextSummary.map((item) => "- " + item),
		"",
		"## Fichiers à inspecter en premier",
		...(plan.filesToInspectFirst.length ? plan.filesToInspectFirst.map((item) => "- " + item) : ["- À déterminer après inspection de la demande"]),
		"",
		"## Étapes",
		...plan.steps.flatMap((step) => [
			"### " + step.id + " — " + step.title,
			step.description,
			...step.filesToInspect.map((file) => "- Fichier : " + file),
			...step.validation.map((item) => "- Validation : " + item),
		]),
		"",
		"## Risques",
		...plan.risks.map((risk) => "- [" + risk.level.toUpperCase() + "] " + risk.title + " — " + risk.detail + " Mitigation : " + risk.mitigation),
		"",
		"## Stratégie de test",
		...plan.testStrategy.map((item) => "- " + item),
		"",
		"## Critères d'acceptation",
		...plan.acceptanceCriteria.map((item) => "- " + item),
		"",
		"Validation humaine requise avant implémentation : " + (plan.humanApprovalRequired ? "oui" : "non"),
		"",
		"## Limites",
		...plan.limitations.map((item) => "- " + item),
	].join("\n")
}
