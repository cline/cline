import { type ClineProviderStage, clineProviderStageTitle } from "@cline/shared/browser"

export {
	CLINE_CREDIT_PURCHASES_ENDED,
	CLINE_PASS_CLOSED,
	type ClineProviderStage,
	clineProviderCapabilities,
	clineProviderStageNotice,
	clineProviderStageTitle,
	resolveClineProviderStage,
} from "@cline/shared/browser"

/** The end of every removed-provider message. The webview matches it to add "Open settings". */
export const CLINE_PROVIDER_REMOVED_GUIDANCE = "Choose another provider to continue. Your tasks and settings are not affected."

/** The chat row for a task blocked after removal, led by the PostHog title when one is set. */
export function clineProviderRemovedMessage(stage?: ClineProviderStage): string {
	return `${clineProviderStageTitle("removed", stage)}. ${CLINE_PROVIDER_REMOVED_GUIDANCE}`
}

/** The message without a PostHog title. */
export const CLINE_PROVIDER_REMOVED_MESSAGE = clineProviderRemovedMessage()
