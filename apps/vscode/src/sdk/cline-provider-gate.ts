import { featureFlagsService } from "@/services/feature-flags"
import { clineProviderCapabilities, clineProviderRemovedMessage } from "@/shared/cline-provider-stage"
import { isClineManagedProvider } from "@/shared/utils/cline"

export class ClineProviderRemovedError extends Error {
	constructor(stage = featureFlagsService.getClineProviderStage()) {
		super(clineProviderRemovedMessage(stage))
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

/** Chat text for a task that failed to start or resume. The removal notice is guidance, so it gets no prefix. */
export function taskErrorText(prefix: string, error: unknown): string {
	if (error instanceof ClineProviderRemovedError) {
		return error.message
	}
	return `${prefix}: ${error instanceof Error ? error.message : String(error)}`
}

export function assertClineProviderAvailable(providerId: string | undefined): void {
	if (isClineProviderRemoved(providerId)) {
		throw new ClineProviderRemovedError()
	}
}
