import { clineProviderStageTitle } from "@cline/shared/browser"

export {
	CLINE_CREDIT_PURCHASES_ENDED,
	CLINE_PASS_CLOSED,
	type ClineProviderStage,
	clineProviderCapabilities,
	clineProviderStageNotice,
	clineProviderStageTitle,
	resolveClineProviderStage,
} from "@cline/shared/browser"

/** The chat row for a task blocked after removal. The webview matches this text to add "Open settings". */
export const CLINE_PROVIDER_REMOVED_MESSAGE = `${clineProviderStageTitle("removed")}. Choose another provider to continue. Your tasks and settings are not affected.`
