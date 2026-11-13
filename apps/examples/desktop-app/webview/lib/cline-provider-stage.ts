import {
	type ClineProviderStage,
	clineProviderCapabilities,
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

export const CLINE_PROVIDER_REMOVED_MESSAGE =
	"Cline provider has been retired. Configure another provider in Settings → Providers before starting or resuming a task. Your saved settings and conversations have not been changed.";

export class ClineProviderRemovedError extends Error {
	constructor() {
		super(CLINE_PROVIDER_REMOVED_MESSAGE);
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
		throw new ClineProviderRemovedError();
	}
}
