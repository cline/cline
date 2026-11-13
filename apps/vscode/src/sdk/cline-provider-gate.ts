import { featureFlagsService } from "@/services/feature-flags"
import { CLINE_PROVIDER_REMOVED_MESSAGE, clineProviderCapabilities } from "@/shared/cline-provider-stage"
import { isClineManagedProvider } from "@/shared/utils/cline"

export class ClineProviderRemovedError extends Error {
	constructor() {
		super(CLINE_PROVIDER_REMOVED_MESSAGE)
		this.name = "ClineProviderRemovedError"
	}
}

/** True once the provider stage reaches "removed" and the provider is Cline-managed. */
export function isClineProviderRemoved(providerId: string | undefined): boolean {
	return (
		!clineProviderCapabilities(featureFlagsService.getClineProviderStage()).canUseClineProvider &&
		isClineManagedProvider(providerId)
	)
}

export function assertClineProviderAvailable(providerId: string | undefined): void {
	if (isClineProviderRemoved(providerId)) {
		throw new ClineProviderRemovedError()
	}
}
