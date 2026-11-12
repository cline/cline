import {
	CLINE_PROVIDER_STAGE_FLAG,
	getCliFeatureFlagsService,
} from "./feature-flags";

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

export function getClineProviderStage(
	service = getCliFeatureFlagsService(),
): ClineProviderStage | undefined {
	return resolveClineProviderStage(
		service.getCacheSnapshot().flagsPayload?.featureFlags?.[
			CLINE_PROVIDER_STAGE_FLAG
		],
	);
}
