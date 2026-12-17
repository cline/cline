import { describe, expect, it } from "vitest";
import {
	REASONING_EFFORT_RATIOS,
	resolveEffectiveReasoningEffort,
	resolveReasoningBudgetFromRatio,
	resolveReasoningEffortRatio,
} from "./reasoning-effort";

describe("reasoning effort", () => {
	it("recognizes maximum effort", () => {
		expect(resolveEffectiveReasoningEffort("MAX", true)).toBe("max");
	});

	it("maps maximum effort to the full available budget", () => {
		expect(
			resolveReasoningBudgetFromRatio({ effort: "max", maxBudget: 32_000 }),
		).toBe(32_000);
	});

	it("recognizes all valid effort values case-insensitively", () => {
		for (const [effort, ratio] of Object.entries(REASONING_EFFORT_RATIOS)) {
			expect(resolveEffectiveReasoningEffort(effort.toUpperCase())).toBe(
				effort,
			);
			expect(resolveReasoningEffortRatio(effort.toUpperCase())).toBe(ratio);
		}

		expect(
			resolveReasoningBudgetFromRatio({ effort: "medium", maxBudget: 32_000 }),
		).toBe(16_000);
		expect(
			resolveReasoningBudgetFromRatio({ effort: "none", maxBudget: 32_000 }),
		).toBe(0);
	});

	it("rejects unknown effort strings and applies fallbackEffort when provided", () => {
		expect(resolveEffectiveReasoningEffort("unknown", true)).toBeUndefined();
		expect(resolveReasoningEffortRatio("unknown")).toBeUndefined();
		expect(
			resolveReasoningEffortRatio("unknown", { fallbackEffort: "medium" }),
		).toBe(0.5);
		expect(
			resolveReasoningBudgetFromRatio({
				effort: "unknown",
				maxBudget: 32_000,
			}),
		).toBeUndefined();
		expect(
			resolveReasoningBudgetFromRatio({
				effort: "unknown",
				maxBudget: 32_000,
				fallbackEffort: "medium",
			}),
		).toBe(16_000);
	});

	it.each([
		"constructor",
		"CONSTRUCTOR",
		"__proto__",
	])("rejects prototype key %s instead of producing a NaN budget", (key) => {
		expect(resolveEffectiveReasoningEffort(key, true)).toBeUndefined();
		expect(resolveReasoningEffortRatio(key)).toBeUndefined();
		expect(resolveReasoningEffortRatio(key, { fallbackEffort: "medium" })).toBe(
			0.5,
		);
		expect(
			resolveReasoningBudgetFromRatio({ effort: key, maxBudget: 32_000 }),
		).toBeUndefined();
		expect(
			resolveReasoningBudgetFromRatio({
				effort: key,
				maxBudget: 32_000,
				fallbackEffort: "medium",
			}),
		).toBe(16_000);
	});
});
