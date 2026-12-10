import { clineProviderStageNotice } from "@shared/cline-provider-stage"
import { isClineManagedProvider } from "@shared/utils/cline"
import { InfoIcon, TriangleAlertIcon } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { cn } from "@/lib/utils"
import { StateServiceClient } from "@/services/grpc-client"
import { isBannerDismissedForSession, markBannerDismissedForSession } from "@/utils/sessionBannerDismissals"

/**
 * The Cline credits and ClinePass notice for users on a Cline provider: a popup
 * once per stage, then a one-line banner. Closing the popup is saved with the
 * other dismissed banners, so it survives restarts.
 */
const ClineProviderStageNotice = () => {
	const { apiConfiguration, clineProviderStage, dismissedBanners, navigateToSettings } = useExtensionState()
	const [, setDismissedVersion] = useState(0)
	const usesCline =
		isClineManagedProvider(apiConfiguration?.planModeApiProvider) ||
		isClineManagedProvider(apiConfiguration?.actModeApiProvider)
	const notice = usesCline ? clineProviderStageNotice(clineProviderStage, "tasks") : undefined
	if (!notice) {
		return null
	}

	const dismissalId = `cline-provider-notice-${notice.stage}`
	const warning = notice.stage === "warning"
	const Icon = warning ? TriangleAlertIcon : InfoIcon
	const tone = warning ? "text-editor-warning-foreground" : "text-foreground"
	const announcementLink = (
		<a className="shrink-0" href={notice.announcementUrl} rel="noreferrer" target="_blank">
			Read the announcement
		</a>
	)

	if (isBannerDismissedForSession(dismissalId) || dismissedBanners?.some(({ bannerId }) => bannerId === dismissalId)) {
		return (
			<div
				className={cn(
					"flex items-center gap-2 border-b px-3 py-1 text-xs",
					warning
						? "border-editor-warning-foreground/40 bg-editor-warning-foreground/10"
						: "border-border-panel bg-quote",
				)}
				role="status">
				<Icon className={cn("size-3 shrink-0", tone)} />
				<span className={cn("min-w-0 flex-1 truncate", tone)} title={notice.title}>
					{notice.title}
				</span>
				{announcementLink}
			</div>
		)
	}

	// The built-in warning names the announcement URL in its text.
	const linkAt = notice.message.indexOf(notice.announcementUrl)
	const dismiss = () => {
		markBannerDismissedForSession(dismissalId)
		setDismissedVersion((version) => version + 1)
		StateServiceClient.dismissBanner({ value: dismissalId }).catch(console.error)
	}

	return (
		<Dialog onOpenChange={(open) => !open && dismiss()} open>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<div className="flex items-start gap-2 pr-6">
					<Icon className={cn("mt-0.5 size-4 shrink-0", tone)} />
					<DialogTitle className={cn("leading-snug", tone)}>{notice.title}</DialogTitle>
				</div>
				<DialogDescription className="whitespace-pre-line">
					{linkAt < 0 ? (
						notice.message
					) : (
						<>
							{notice.message.slice(0, linkAt)}
							<a href={notice.announcementUrl} rel="noreferrer" target="_blank">
								{notice.announcementUrl}
							</a>
							{notice.message.slice(linkAt + notice.announcementUrl.length)}
						</>
					)}
				</DialogDescription>
				<div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
					{linkAt < 0 && announcementLink}
					<a href={notice.refundsUrl} rel="noreferrer" target="_blank">
						Refunds and billing
					</a>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button
						onClick={() => {
							dismiss()
							navigateToSettings("api-config")
						}}>
						Choose another provider
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	)
}

export default ClineProviderStageNotice
