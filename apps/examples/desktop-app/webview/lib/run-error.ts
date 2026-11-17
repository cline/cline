import { isClineNotSubscribedMessage } from "@cline/llms/browser";
import type { ProviderAuthInfo } from "@cline/shared/browser";
import {
	isCredentialFailure,
	resolveCredentialFailureHint,
} from "@/hooks/chat-session/helpers";

/** Error-role notice that is not a failure and is shown verbatim. */
export const HUB_INTERRUPTED_MESSAGE_KIND = "hub_interrupted";

export const CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE =
	"ClinePass is only available to existing subscribers. Choose another provider in Settings → Providers.";

/** Swaps the SDK ClinePass error, which links to the subscribe page, once purchases stop. */
export function withoutClinePassOffer(text: string, canPurchase: boolean) {
	return !canPurchase && isClineNotSubscribedMessage(text)
		? CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE
		: text;
}

/** The same presentation for live failures and restored transcript errors. */
export function formatRunError(
	detail: string,
	providerId = "",
	providerAuth?: ProviderAuthInfo,
	canPurchase = true,
): string {
	if (withoutClinePassOffer(detail, canPurchase) !== detail) {
		return CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE;
	}
	const description = detail.trim();
	const guidance = resolveCredentialFailureHint(providerId, providerAuth);
	const looksCredentialRelated =
		!description || isCredentialFailure(description);
	return [
		description
			? description.startsWith("The run failed")
				? description
				: `The run failed: ${description}`
			: "The run failed before a response was produced.",
		looksCredentialRelated && !description.includes(guidance) ? guidance : "",
	]
		.filter(Boolean)
		.join(" ");
}
