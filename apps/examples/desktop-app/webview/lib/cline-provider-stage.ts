export const CLINE_PROVIDER_STAGE_FLAG = "code-cline-provider-stage";

const STAGES = ["paused"] as const;

export interface ClineProviderStage {
	stage: (typeof STAGES)[number];
}

/** variant: the PostHog flag value. Any truthy unknown variant falls back to "paused". */
export function resolveClineProviderStage(
	variant: unknown,
): ClineProviderStage | undefined {
	if (!variant) return undefined;
	return { stage: STAGES.find((value) => value === variant) ?? "paused" };
}
