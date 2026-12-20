export type TddScenarioCategory = "happy-path" | "validation" | "boundary" | "error-handling" | "regression" | "security"

export interface TddScenario {
	id: string
	category: TddScenarioCategory
	title: string
	objective: string
	given: string
	when: string
	then: string
	priority: "high" | "medium" | "low"
}

export interface TddScenarioInput {
	request: string
	projectName: string
	testFrameworks?: string[]
	unmatchedSourceFiles?: string[]
	targetFiles?: string[]
	maxScenarios?: number
}

export interface TddScenarioPlan {
	projectName: string
	request: string
	suggestedFrameworks: string[]
	targetFiles: string[]
	scenarios: TddScenario[]
	limitations: string[]
	humanReviewRequired: true
}

/**
 * Produces framework-agnostic TDD proposals. This deterministic planner does not
 * inspect source contents, generate executable code, run tests, or modify files.
 */
export function createTddScenarioPlan(input: TddScenarioInput): TddScenarioPlan {
	const request = input.request.trim().replace(/\s+/g, " ").slice(0, 2000)
	const lower = request.toLowerCase()
	const maxScenarios = Math.max(1, Math.min(12, input.maxScenarios ?? 6))
	const scenarios: TddScenario[] = [
		{
			id: "happy-path",
			category: "happy-path",
			title: "Comportement nominal",
			objective: "Vérifier que la fonctionnalité répond au besoin principal.",
			given: "Un contexte valide et toutes les dépendances nécessaires sont disponibles.",
			when: "L'utilisateur ou le système déclenche le comportement demandé : " + (request || "fonctionnalité à préciser"),
			then: "Le résultat attendu est obtenu et respecte les critères d'acceptation définis.",
			priority: "high",
		},
		{
			id: "validation",
			category: "validation",
			title: "Entrées invalides",
			objective: "Vérifier le rejet contrôlé des données absentes, mal formées ou non conformes.",
			given: "Une ou plusieurs entrées ne respectent pas le contrat attendu.",
			when: "La fonctionnalité reçoit ces entrées invalides.",
			then: "Une erreur explicite et maîtrisée est produite, sans état incohérent.",
			priority: "high",
		},
		{
			id: "boundary",
			category: "boundary",
			title: "Valeurs limites et cas vides",
			objective: "Vérifier les bornes, collections vides, valeurs minimales et maximales pertinentes.",
			given: "Les données se trouvent à une limite fonctionnelle ou structurelle.",
			when: "Le comportement est exécuté avec ces données limites.",
			then: "Le résultat respecte les règles métier et ne provoque ni exception inattendue ni corruption.",
			priority: "medium",
		},
		{
			id: "error-handling",
			category: "error-handling",
			title: "Défaillance d'une dépendance",
			objective: "Vérifier la résilience lorsque réseau, stockage ou service externe échoue.",
			given: "Une dépendance requise retourne une erreur, expire ou devient indisponible.",
			when: "La fonctionnalité tente de poursuivre son traitement.",
			then: "L'échec est propagé ou récupéré selon le contrat, avec un état cohérent.",
			priority: "medium",
		},
		{
			id: "regression",
			category: "regression",
			title: "Compatibilité avec l'existant",
			objective: "S'assurer que les comportements existants liés au périmètre restent inchangés.",
			given: "Les parcours existants et leurs données de référence sont disponibles.",
			when: "La nouvelle fonctionnalité est utilisée avec ces parcours.",
			then: "Aucune régression n'est observée sur les contrats et résultats déjà établis.",
			priority: "high",
		},
	]
	if (/(auth|login|connexion|password|mot de passe|permission|role|rôle|token|session|security|sécurit)/i.test(lower)) {
		scenarios.push({
			id: "security",
			category: "security",
			title: "Accès non autorisé et données sensibles",
			objective: "Vérifier les contrôles d'accès et la protection des informations sensibles.",
			given: "Un utilisateur non authentifié ou dépourvu des droits requis tente l'opération.",
			when: "Il accède à la fonctionnalité ou fournit des données d'authentification invalides.",
			then: "L'accès est refusé conformément aux règles, sans divulgation d'information sensible.",
			priority: "high",
		})
	}
	const selected = scenarios.slice(0, maxScenarios)
	return {
		projectName: input.projectName,
		request,
		suggestedFrameworks: [...new Set((input.testFrameworks ?? []).filter(Boolean))].sort(),
		targetFiles: [...new Set([...(input.targetFiles ?? []), ...(input.unmatchedSourceFiles ?? [])].filter(Boolean))].slice(0, 12),
		scenarios: selected,
		limitations: [
			"Les scénarios sont des modèles génériques dérivés de la demande ; ils ne constituent pas une compréhension sémantique du code.",
			"Les fichiers cibles sont des pistes issues des entrées fournies et doivent être confirmés par inspection.",
			"Aucun code de test exécutable n'est généré et aucun test n'est lancé.",
			"Les critères Given/When/Then doivent être adaptés aux règles métier et aux contrats réels du projet.",
		],
		humanReviewRequired: true,
	}
}

export function formatTddScenarioPlan(plan: TddScenarioPlan): string {
	return [
		"# BF2B DEV AI — TDD Scenario Plan",
		"",
		"Projet : " + plan.projectName,
		"Demande : " + (plan.request || "À préciser"),
		"Frameworks de test détectés : " + (plan.suggestedFrameworks.join(", ") || "non identifiés"),
		"",
		"## Fichiers candidats à inspecter",
		...(plan.targetFiles.length ? plan.targetFiles.map((file) => "- " + file) : ["- À déterminer après inspection du code"]),
		"",
		"## Scénarios proposés",
		...plan.scenarios.flatMap((scenario) => [
			"### [" + scenario.priority.toUpperCase() + "] " + scenario.title,
			"Objectif : " + scenario.objective,
			"Given : " + scenario.given,
			"When : " + scenario.when,
			"Then : " + scenario.then,
			"",
		]),
		"## Limites",
		...plan.limitations.map((item) => "- " + item),
		"",
		"Validation humaine requise : " + (plan.humanReviewRequired ? "oui" : "non"),
	].join("\n")
}
