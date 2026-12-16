import { clineProviderStageNotice } from "@shared/cline-provider-stage"
import { isClineManagedProvider } from "@shared/utils/cline"
import { ArrowRightIcon, InfoIcon, TriangleAlertIcon } from "lucide-react"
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

	if (isBannerDismissedForSession(dismissalId) || dismissedBanners?.some(({ bannerId }) => bannerId === dismissalId)) {
		return (
			<a
				className={cn(
					"flex items-center gap-2 border-b px-3 py-1 text-xs hover:opacity-80",
					tone,
					warning
						? "border-editor-warning-foreground/40 bg-editor-warning-foreground/10"
						: "border-border-panel bg-quote",
				)}
				href={notice.announcementUrl}
				rel="noreferrer"
				target="_blank"
				title={notice.title}>
				<Icon className="size-3 shrink-0" />
				{/* Shorter than the title so a narrow sidebar does not truncate it; same day as CLINE_PROVIDER_END_DATE. */}
				<span className="min-w-0 flex-1 truncate">ClinePass {warning ? "ends" : "ended"} on Jan 15, 2027</span>
				<ArrowRightIcon className="size-3 shrink-0" />
			</a>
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
			<DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4">
				<div className="flex items-start gap-2 pr-6">
					<Icon className={cn("mt-0.5 size-3.5 shrink-0", tone)} />
					<DialogTitle className={cn("text-base leading-snug", tone)}>{notice.title}</DialogTitle>
				</div>
				<DialogDescription className="whitespace-pre-line">
					{linkAt < 0 ? (
						<>
							{notice.message}
							{"\n\n"}
							<a href={notice.announcementUrl} rel="noreferrer" target="_blank">
								Read the announcement
							</a>
						</>
					) : (
						<>
							{notice.message.slice(0, linkAt)}
							<a href={notice.announcementUrl} rel="noreferrer" target="_blank">
								{notice.announcementUrl}
							</a>
							{notice.message.slice(linkAt + notice.announcementUrl.length)}
						</>
					)}
					{"\n\n"}See our ClinePass refund policy here:{" "}
					<a href={notice.refundsUrl} rel="noreferrer" target="_blank">
						{notice.refundsUrl}
					</a>
				</DialogDescription>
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
