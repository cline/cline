import { describe, expect, it } from "bun:test"
import { createTddScenarioPlan, formatTddScenarioPlan } from "../TddScenarioPlanner"

describe("BF2B TDD Scenario Planner", () => {
	it("proposes core scenarios without executing or generating test code", () => {
		const plan = createTddScenarioPlan({ request: "Ajouter une recherche", projectName: "demo", testFrameworks: ["Vitest"] })
		expect(plan.scenarios.map((item) => item.category)).toEqual(["happy-path", "validation", "boundary", "error-handling", "regression"])
		expect(plan.suggestedFrameworks).toEqual(["Vitest"])
		expect(plan.humanReviewRequired).toBe(true)
		expect(plan.limitations.some((item) => item.includes("Aucun code de test"))).toBe(true)
	})

	it("adds a security scenario for authentication and authorization requests", () => {
		const plan = createTddScenarioPlan({ request: "Ajouter une authentification et des rôles", projectName: "demo" })
		expect(plan.scenarios.some((item) => item.category === "security")).toBe(true)
	})

	it("bounds the request, scenario count and target files", () => {
		const plan = createTddScenarioPlan({
			request: "x".repeat(2500), projectName: "demo", maxScenarios: 99,
			targetFiles: Array.from({ length: 20 }, (_, index) => "src/" + index + ".ts"),
		})
		expect(plan.request.length).toBe(2000)
		expect(plan.scenarios.length).toBe(6)
		expect(plan.targetFiles.length).toBe(12)
	})

	it("deduplicates target files and formats a readable report", () => {
		const plan = createTddScenarioPlan({
			request: "Ajouter une API", projectName: "demo",
			targetFiles: ["src/api.ts"], unmatchedSourceFiles: ["src/api.ts", "src/user.ts"],
		})
		expect(plan.targetFiles).toEqual(["src/api.ts", "src/user.ts"])
		expect(formatTddScenarioPlan(plan)).toContain("Given :")
		expect(formatTddScenarioPlan(plan)).toContain("Validation humaine requise : oui")
	})
})
