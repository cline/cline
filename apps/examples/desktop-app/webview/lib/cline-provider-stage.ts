import {
	type ClineProviderStage,
	clineProviderCapabilities,
	clineProviderStageTitle,
} from "@cline/shared/browser";

export {
	type ClineProviderStage,
	clineProviderCapabilities,
	resolveClineProviderStage,
} from "@cline/shared/browser";

export const CLINE_PROVIDER_STAGE_FLAG = "code-cline-provider-stage";

export function isClineManagedProvider(provider: string | undefined): boolean {
	return provider === "cline" || provider === "cline-pass";
}

/** The end of every removed-provider message; the transcript matches on it. */
export const CLINE_PROVIDER_REMOVED_GUIDANCE =
	"Choose another provider to continue. Your conversations and settings are not affected.";

/** Led by the PostHog title when one is set, so it names the notice's date. */
export function clineProviderRemovedMessage(
	state?: ClineProviderStage,
): string {
	return `${clineProviderStageTitle("removed", state)}. ${CLINE_PROVIDER_REMOVED_GUIDANCE}`;
}

/** The message without a PostHog title. */
export const CLINE_PROVIDER_REMOVED_MESSAGE = clineProviderRemovedMessage();

export class ClineProviderRemovedError extends Error {
	constructor(state?: ClineProviderStage) {
		super(clineProviderRemovedMessage(state));
		this.name = "ClineProviderRemovedError";
	}
}

export function assertClineProviderAvailable(
	state: ClineProviderStage | undefined,
	providerId: string | undefined,
): void {
	if (
		!clineProviderCapabilities(state).canUseClineProvider &&
		isClineManagedProvider(providerId)
	) {
		throw new ClineProviderRemovedError(state);
	}
}
