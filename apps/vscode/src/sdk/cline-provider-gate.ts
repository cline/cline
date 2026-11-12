import { featureFlagsService } from "@/services/feature-flags"
import { CLINE_PROVIDER_REMOVED_MESSAGE } from "@/shared/cline-provider-stage"
import { isClineManagedProvider } from "@/shared/utils/cline"

export class ClineProviderRemovedError extends Error {
	constructor() {
		super(CLINE_PROVIDER_REMOVED_MESSAGE)
		this.name = "ClineProviderRemovedError"
	}
}

/** True once the provider stage reaches "removed" and the provider is Cline-managed. */
export function isClineProviderRemoved(providerId: string | undefined): boolean {
	return featureFlagsService.getClineProviderStage()?.stage === "removed" && isClineManagedProvider(providerId)
}

export function assertClineProviderAvailable(providerId: string | undefined): void {
	if (isClineProviderRemoved(providerId)) {
		throw new ClineProviderRemovedError()
	}
}
