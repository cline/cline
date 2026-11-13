import { clineProviderCapabilities } from "@shared/cline-provider-stage"
import { isClineManagedProvider } from "@shared/utils/cline"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useExtensionState } from "@/context/ExtensionStateContext"

// Module scope lives as long as the webview, so the popup shows at most once per launch.
let dismissed = false

export function clearClineProviderStageDismissalsForTesting() {
	dismissed = false
}

const DEFAULT_COPY = {
	warning: {
		title: "Cline provider is retiring",
		message:
			"Thank you for supporting Cline over the years. You can keep using your Cline account for now. To continue afterward, choose another provider. Your conversations and projects will stay available.",
	},
	removed: {
		title: "Cline provider has been retired",
		message:
			"Thank you for supporting Cline over the years. To start new tasks, choose another provider. Your saved settings, conversations, and projects stay available.",
	},
}

const ClineProviderStageNotice = () => {
	const { apiConfiguration, clineProviderStage, navigateToSettings } = useExtensionState()
	const [, setDismissedVersion] = useState(0)
	const usesCline =
		isClineManagedProvider(apiConfiguration?.planModeApiProvider) ||
		isClineManagedProvider(apiConfiguration?.actModeApiProvider)
	if (dismissed || !usesCline || !clineProviderCapabilities(clineProviderStage).showNotice) {
		return null
	}

	const copy = DEFAULT_COPY[clineProviderStage?.stage === "removed" ? "removed" : "warning"]
	const announcement = clineProviderStage?.announcement
	const title = announcement?.title ?? copy.title
	const message = announcement?.message ?? copy.message
	const dismiss = () => {
		dismissed = true
		setDismissedVersion((version) => version + 1)
	}

	return (
		<Dialog onOpenChange={(open) => !open && dismiss()} open>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogTitle className="pr-6 leading-snug">{title}</DialogTitle>
				<DialogDescription className="whitespace-pre-line">{message}</DialogDescription>
				{announcement?.supportUrl && (
					<a className="w-fit text-sm" href={announcement.supportUrl} rel="noreferrer" target="_blank">
						Billing and migration support
					</a>
				)}
				<Button
					className="w-fit"
					onClick={() => {
						dismiss()
						navigateToSettings("api-config")
					}}>
					Configure another provider
				</Button>
			</DialogContent>
		</Dialog>
	)
}

export default ClineProviderStageNotice
