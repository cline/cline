import type { ReasoningLevel } from "./reasoning-options";

export const REASONING_EFFORT_RATIOS = {
	max: 1,
	xhigh: 0.95,
	high: 0.8,
	medium: 0.5,
	low: 0.2,
	minimal: 0.1,
	none: 0,
} as const satisfies Record<ReasoningLevel, number>;

export type ReasoningEffortValue = ReasoningLevel;
export const DEFAULT_REASONING_EFFORT: ReasoningEffortValue | undefined =
	undefined;

function isReasoningEffortValue(value: string): value is ReasoningEffortValue {
	return Object.hasOwn(REASONING_EFFORT_RATIOS, value);
}

export function resolveEffectiveReasoningEffort(
	reasoningEffort?: string,
	thinking?: boolean,
): ReasoningEffortValue | undefined {
	if (typeof reasoningEffort === "string") {
		const normalizedEffort = reasoningEffort.toLowerCase();
		if (isReasoningEffortValue(normalizedEffort)) {
			return normalizedEffort;
		}
	}

	return thinking ? DEFAULT_REASONING_EFFORT : undefined;
}

export function resolveReasoningEffortRatio(
	effort?: string,
	options?: { fallbackEffort?: ReasoningEffortValue },
): number | undefined {
	const normalizedEffort =
		typeof effort === "string" ? effort.toLowerCase() : undefined;

	if (normalizedEffort && isReasoningEffortValue(normalizedEffort)) {
		return REASONING_EFFORT_RATIOS[normalizedEffort];
	}

	if (
		options?.fallbackEffort &&
		isReasoningEffortValue(options.fallbackEffort)
	) {
		return REASONING_EFFORT_RATIOS[options.fallbackEffort];
	}

	return undefined;
}

export function resolveReasoningBudgetFromRatio(options: {
	effort?: string;
	maxBudget: number;
	scaleTokens?: number;
	minimumBudget?: number;
	fallbackEffort?: ReasoningEffortValue;
}): number | undefined {
	const ratio = resolveReasoningEffortRatio(options.effort, {
		fallbackEffort: options.fallbackEffort,
	});
	if (ratio === undefined) {
		return undefined;
	}
	if (ratio <= 0) {
		return 0;
	}

	const minimumBudget = options.minimumBudget ?? 1;
	if (options.maxBudget < minimumBudget) {
		return undefined;
	}

	const scaleTokens = options.scaleTokens ?? options.maxBudget;
	return Math.min(
		Math.max(Math.floor(scaleTokens * ratio), minimumBudget),
		options.maxBudget,
	);
}
