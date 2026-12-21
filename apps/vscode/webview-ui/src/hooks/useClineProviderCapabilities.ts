import { clineProviderCapabilities } from "@shared/cline-provider-stage"
import { useExtensionState } from "@/context/ExtensionStateContext"

/** What the current Cline provider stage allows; see clineProviderCapabilities. */
export function useClineProviderCapabilities() {
	return clineProviderCapabilities(useExtensionState().clineProviderStage)
}
