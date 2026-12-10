import { CLINE_PASS_CLOSED } from "@shared/cline-provider-stage"
import { VSCodeButton } from "@vscode/webview-ui-toolkit/react"
import React from "react"
import VSCodeButtonLink from "@/components/common/VSCodeButtonLink"
import { useClineAuth } from "@/context/ClineAuthContext"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { useClineProviderCapabilities } from "@/hooks/useClineProviderCapabilities"

interface EntitlementErrorProps {
	message?: string
	retryFailedRequest?: () => Promise<boolean>
}

// Relative (no leading slash) so it appends to path-prefixed app URLs (e.g. self-hosted/proxy) instead of resetting to origin.
const CLINE_PASS_SUBSCRIBE_PATH = "dashboard/subscription"

const HEADLINE = "This model requires a ClinePass subscription."

function buildSubscribeUrl(appBaseUrl?: string): string | undefined {
	if (!appBaseUrl) {
		return undefined
	}
	try {
		const base = appBaseUrl.endsWith("/") ? appBaseUrl : `${appBaseUrl}/`
		const url = new URL(CLINE_PASS_SUBSCRIBE_PATH, base)
		url.searchParams.set("personal", "true")
		return url.toString()
	} catch {
		// Malformed appBaseUrl: omit the link rather than crashing the error card.
		return undefined
	}
}

const EntitlementError: React.FC<EntitlementErrorProps> = ({ message, retryFailedRequest }) => {
	const { clineUser } = useClineAuth()
	const { navigateToSettings } = useExtensionState()
	const { canPurchase } = useClineProviderCapabilities()
	const subscribeUrl = canPurchase ? buildSubscribeUrl(clineUser?.appBaseUrl) : undefined
	// The SDK detail carries its own subscribe link, so drop it once purchases stop.
	const backendDetail = canPurchase && message && message !== HEADLINE ? message : undefined

	return (
		<div className="p-2 border-none rounded-md mb-2 bg-(--vscode-textBlockQuote-background)">
			<div className="mb-3">
				<div className="text-error mb-2">{HEADLINE}</div>
				<div className="text-(--vscode-descriptionForeground) text-xs">
					{canPurchase
						? "Subscribe to ClinePass to use this model, then retry your request."
						: `${CLINE_PASS_CLOSED} Choose another provider to continue.`}
				</div>
				{backendDetail && (
					<div className="text-(--vscode-descriptionForeground) text-xs mt-1 opacity-80 wrap-anywhere">
						{backendDetail}
					</div>
				)}
			</div>

			{!canPurchase && (
				<VSCodeButton className="w-full mb-2" onClick={() => navigateToSettings("api-config")}>
					Open settings
				</VSCodeButton>
			)}

			{subscribeUrl && (
				<VSCodeButtonLink className="w-full mb-2" href={subscribeUrl}>
					<span className="codicon codicon-rocket mr-[6px] text-[14px]" />
					Get ClinePass
				</VSCodeButtonLink>
			)}

			<VSCodeButton
				appearance="secondary"
				className="w-full"
				disabled={!retryFailedRequest}
				onClick={async () => {
					try {
						await retryFailedRequest?.()
					} catch (error) {
						console.error("Error invoking action:", error)
					}
				}}>
				<span className="codicon codicon-refresh mr-1.5" />
				Retry Request
			</VSCodeButton>
		</div>
	)
}

export default EntitlementError
