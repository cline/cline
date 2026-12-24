import { describe, expect, it } from "bun:test"
import type { ProjectAnalysisReport } from "../ProjectIntelligence"
import type { ProjectArchitectureReport } from "../ProjectArchitecture"
import type { IntelligentDiagnosticReport } from "../CodeDiagnosticPrioritizer"
import { createDevelopmentPlan, formatDevelopmentPlan } from "../DevelopmentPlanner"

const project: ProjectAnalysisReport = {
	rootPath: "/workspace/demo", projectName: "demo", filesScanned: 40, directoriesScanned: 5, truncated: false,
	languages: [{ name: "TypeScript", files: 30 }], frameworks: ["React"], packageManagers: ["pnpm"],
	dependencies: ["react"], scripts: ["test", "build"], configurationFiles: ["tsconfig.json"], recommendations: [],
}
const architecture: ProjectArchitectureReport = {
	filesAnalyzed: 20, localImports: 25, externalImports: 4, unresolvedLocalImports: 1, truncated: false,
	nodes: [{ id: "n0", file: "src/app.ts" }], edges: [{ from: "n0", to: "n1", imports: "2" }],
	externalPackages: ["react"], unresolvedImports: [{ file: "src/app.ts", specifier: "./missing" }], mermaid: "flowchart TD",
}
const diagnostics: IntelligentDiagnosticReport = {
	filesScanned: 40, truncated: false, qualityScore: 88, riskLevel: "moderate",
	findings: [{
		ruleId: "BF2B-DYNAMIC-CODE", severity: "high", file: "src/security.ts", line: 10,
		evidence: "eval()", recommendation: "Review dynamic code", confidence: "medium",
		priority: "P1", cause: "Dynamic execution", impact: "Security risk",
	}],
	priorityCounts: { P0: 0, P1: 1, P2: 0, P3: 0 }, limitations: "Indicative",
}

describe("BF2B Development Planner", () => {
	it("builds a structured plan using existing analysis reports", () => {
		const plan = createDevelopmentPlan({ request: "  Add secure   validation  ", project, architecture, diagnostics })
		expect(plan.request).toBe("Add secure validation")
		expect(plan.projectName).toBe("demo")
		expect(plan.filesToInspectFirst).toContain("src/security.ts")
		expect(plan.filesToInspectFirst).toContain("src/app.ts")
		expect(plan.steps.map((step) => step.id)).toEqual(["understand", "inspect", "design", "implement", "verify"])
		expect(plan.humanApprovalRequired).toBe(true)
	})

	it("flags incomplete analysis and high-priority findings", () => {
		const plan = createDevelopmentPlan({
			request: "Review project",
			project: { ...project, truncated: true },
			architecture,
			diagnostics,
		})
		expect(plan.risks.some((risk) => risk.title === "Contexte incomplet")).toBe(true)
		expect(plan.risks.some((risk) => risk.title === "Constats prioritaires à confirmer")).toBe(true)
	})

	it("bounds the request and formats a readable report", () => {
		const plan = createDevelopmentPlan({ request: "x".repeat(3000), project, architecture, diagnostics })
		expect(plan.request.length).toBe(2000)
		expect(formatDevelopmentPlan(plan)).toContain("Validation humaine requise avant implémentation : oui")
		expect(formatDevelopmentPlan(plan)).toContain("Stratégie de test")
	})

	it("handles an empty request and empty analysis results safely", () => {
		const emptyArchitecture: ProjectArchitectureReport = {
			filesAnalyzed: 0, localImports: 0, externalImports: 0, unresolvedLocalImports: 0, truncated: false,
			nodes: [], edges: [], externalPackages: [], unresolvedImports: [], mermaid: "flowchart TD",
		}
		const emptyDiagnostics: IntelligentDiagnosticReport = {
			filesScanned: 0, truncated: false, qualityScore: 100, riskLevel: "low", findings: [],
			priorityCounts: { P0: 0, P1: 0, P2: 0, P3: 0 }, limitations: "Indicative",
		}
		const plan = createDevelopmentPlan({ request: " ", project, architecture: emptyArchitecture, diagnostics: emptyDiagnostics })
		expect(plan.objective).toContain("préciser")
		expect(plan.filesToInspectFirst).toEqual([])
		expect(plan.risks[0].level).toBe("low")
	})
})
