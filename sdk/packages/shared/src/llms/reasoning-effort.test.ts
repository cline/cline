import { describe, expect, it } from "vitest";
import {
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

	it("does not treat inherited Object keys as reasoning efforts", () => {
		for (const effort of ["constructor", "__proto__", "toString"]) {
			expect(resolveEffectiveReasoningEffort(effort, true)).toBeUndefined();
			expect(resolveReasoningEffortRatio(effort)).toBeUndefined();
			expect(
				resolveReasoningBudgetFromRatio({ effort, maxBudget: 32_000 }),
			).toBeUndefined();
		}
	});
});
