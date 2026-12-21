import { openRouterDefaultModelId } from "@shared/api"
import { BANNER_DATA, BannerAction, BannerActionType, BannerCardData } from "@shared/cline/banner"
import { EmptyRequest } from "@shared/proto/cline/common"
import type { Worktree } from "@shared/proto/cline/worktree"
import { TrackWorktreeViewOpenedRequest } from "@shared/proto/cline/worktree"
import { isClineManagedProvider } from "@shared/utils/cline"
import { GitBranch, Sparkles } from "lucide-react"
import React, { useCallback, useEffect, useMemo, useState } from "react"
import RunningCloudTasks from "@/components/cloud/RunningCloudTasks"
import { TaskTargetPanel } from "@/components/cloud/TaskTargetPanel"
import BannerCarousel, { BannerData } from "@/components/common/BannerCarousel"
import WhatsNewModal from "@/components/common/WhatsNewModal"
import HistoryPreview from "@/components/history/HistoryPreview"
import { useApiConfigurationHandlers } from "@/components/settings/utils/useApiConfigurationHandlers"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import HomeHeader from "@/components/welcome/HomeHeader"
import { SuggestedTasks } from "@/components/welcome/SuggestedTasks"
import CreateWorktreeModal from "@/components/worktrees/CreateWorktreeModal"
import { useClineAuth } from "@/context/ClineAuthContext"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { useClinePassPromo } from "@/hooks/useClinePassPromo"
import { useClineProviderCapabilities } from "@/hooks/useClineProviderCapabilities"
import { AccountServiceClient, StateServiceClient, UiServiceClient, WorktreeServiceClient } from "@/services/grpc-client"
import { convertBannerData } from "@/utils/bannerUtils"
import { getCurrentPlatform } from "@/utils/platformUtils"
import { getSessionDismissedBannerIds, markBannerDismissedForSession } from "@/utils/sessionBannerDismissals"
import { WelcomeSectionProps } from "../../types/chatTypes"

// Shares the legacy extension's banner id so a dismissal there carries over here.
const CLINE_PASS_PROMO_BANNER_ID = "cline-pass-home-promo-v2"

/** Banner actions that sign users in to Cline or switch them to a Cline provider. isClineUserOnly is audience targeting, not content. */
export function pushesClineProvider(banner: BannerCardData): boolean {
	return !!banner.actions?.some(
		(action) =>
			action.action === BannerActionType.ShowAccount ||
			action.action === BannerActionType.SetModel ||
			(action.action === BannerActionType.ShowApiSettings && isClineManagedProvider(action.arg)),
	)
}

/**
 * Welcome section shown when there's no active task
 * Includes info banner, announcements, home header, and history preview
 */
export const WelcomeSection: React.FC<WelcomeSectionProps> = ({
	isVisible,
	showAnnouncement,
	hideAnnouncement,
	showHistoryView,
	version,
	taskHistory,
	shouldShowQuickWins,
}) => {
	const { lastDismissedInfoBannerVersion, lastDismissedCliBannerVersion, lastDismissedModelBannerVersion, dismissedBanners } =
		useExtensionState()

	// Track if we've shown the "What's New" modal this session
	const [hasShownWhatsNewModal, setHasShownWhatsNewModal] = useState(false)
	const [showWhatsNewModal, setShowWhatsNewModal] = useState(false)

	// Quick launch worktree modal
	const [showCreateWorktreeModal, setShowCreateWorktreeModal] = useState(false)
	const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null)
	const [currentWorktree, setCurrentWorktree] = useState<Worktree | null>(null)

	// Check if we're in a git repo and get current worktree info on mount
	useEffect(() => {
		WorktreeServiceClient.listWorktrees(EmptyRequest.create({}))
			.then((result) => {
				const canUseWorktrees = result.isGitRepo && !result.isMultiRoot && !result.isSubfolder
				setIsGitRepo(canUseWorktrees)
				if (canUseWorktrees) {
					const current = result.worktrees.find((w) => w.isCurrent)
					setCurrentWorktree(current || null)
				}
			})
			.catch(() => setIsGitRepo(false))
	}, [])

	const { clineUser } = useClineAuth()
	const {
		openRouterModels,
		navigateToSettings,
		navigateToSettingsModelPicker,
		navigateToWorktrees,
		worktreesEnabled,
		banners,
		welcomeBanners,
		cloudSessionsEnabled,
	} = useExtensionState()
	const { canSignUp } = useClineProviderCapabilities()
	// Stop Cline sign-up and switch nudges once a provider stage is set.
	const isClineCommercialBanner = useCallback(
		(banner: BannerCardData) => !canSignUp && pushesClineProvider(banner),
		[canSignUp],
	)
	const visibleWelcomeBanners = useMemo(
		() => welcomeBanners?.filter((banner) => !isClineCommercialBanner(banner)),
		[isClineCommercialBanner, welcomeBanners],
	)
	const { handleFieldsChange } = useApiConfigurationHandlers()
	const { isClinePassEnabled, isUsingClinePass, openSubscribePage, switchToClinePassProvider } = useClinePassPromo()
	// Seeded from the session-scoped record so dismissals survive unmounts.
	const [dismissedLocalBanners, setDismissedLocalBanners] = useState<Set<string>>(() => getSessionDismissedBannerIds())

	// Open modal once we have welcome banners
	useEffect(() => {
		if (showAnnouncement && !hasShownWhatsNewModal && visibleWelcomeBanners && visibleWelcomeBanners.length > 0) {
			setShowWhatsNewModal(true)
			setHasShownWhatsNewModal(true)
		}
	}, [visibleWelcomeBanners, showAnnouncement, hasShownWhatsNewModal])

	const handleCloseWhatsNewModal = useCallback(() => {
		setShowWhatsNewModal(false)
		// Call hideAnnouncement to persist dismissal (same as old banner behavior)
		hideAnnouncement()
		if (welcomeBanners && welcomeBanners.length > 0) {
			for (const banner of welcomeBanners) {
				StateServiceClient.dismissBanner({ value: banner.id }).catch(console.error)
			}
		}
	}, [hideAnnouncement, welcomeBanners])

	// Handle click on home page worktree element with telemetry
	const handleWorktreeClick = useCallback(() => {
		WorktreeServiceClient.trackWorktreeViewOpened(TrackWorktreeViewOpenedRequest.create({ source: "home_page" })).catch(
			console.error,
		)
		navigateToWorktrees()
	}, [navigateToWorktrees])

	/**
	 * Check if a banner has been dismissed based on its ID or legacy version
	 */
	const isBannerDismissed = useCallback(
		(bannerId: string): boolean => {
			// Check if banner is in the dismissed banners list (new approach)
			if (
				dismissedBanners?.some((dismissed: { bannerId: string; dismissedAt: number }) => dismissed.bannerId === bannerId)
			) {
				return true
			}

			// Legacy version-based tracking (deprecated)
			if (bannerId.startsWith("info-banner")) {
				return (lastDismissedInfoBannerVersion ?? 0) >= 1
			}
			if (bannerId.startsWith("new-model")) {
				return (lastDismissedModelBannerVersion ?? 0) >= 1
			}
			if (bannerId.startsWith("cli-")) {
				return (lastDismissedCliBannerVersion ?? 0) >= 1
			}
			return false
		},
		[dismissedBanners, lastDismissedInfoBannerVersion, lastDismissedModelBannerVersion, lastDismissedCliBannerVersion],
	)

	/**
	 * Banner configuration from backend
	 * In production, this would come from an API/gRPC call
	 * For now, using EXAMPLE_BANNER_DATA with version-based filtering
	 */
	const bannerConfig = useMemo((): BannerCardData[] => {
		// Filter banners based on version tracking and user status
		return BANNER_DATA.filter((banner) => {
			if (isBannerDismissed(banner.id) || isClineCommercialBanner(banner)) {
				return false
			}

			if (banner.isClineUserOnly !== undefined) {
				return banner.isClineUserOnly === !!clineUser
			}

			if (banner.platforms && !banner.platforms.includes(getCurrentPlatform())) {
				return false
			}

			return true
		})
	}, [isBannerDismissed, isClineCommercialBanner, clineUser])

	/**
	 * Action handler - maps action types to actual implementations
	 */
	const handleBannerAction = useCallback(
		(action: BannerAction) => {
			switch (action.action) {
				case BannerActionType.Link:
					if (action.arg) {
						UiServiceClient.openUrl({ value: action.arg }).catch(console.error)
					}
					break

				case BannerActionType.SetModel: {
					const modelId = action.arg || openRouterDefaultModelId
					const initialModelTab = action.tab || "recommended"
					handleFieldsChange({
						planModeOpenRouterModelId: modelId,
						actModeOpenRouterModelId: modelId,
						planModeOpenRouterModelInfo: openRouterModels[modelId],
						actModeOpenRouterModelInfo: openRouterModels[modelId],
						planModeApiProvider: "cline",
						actModeApiProvider: "cline",
					})
					navigateToSettingsModelPicker({ targetSection: "api-config", initialModelTab })
					break
				}

				case BannerActionType.ShowAccount:
					AccountServiceClient.accountLoginClicked({}).catch((err) => console.error("Failed to get login URL:", err))
					break

				case BannerActionType.ShowApiSettings:
					if (action.arg) {
						// Pre-select the provider before navigating
						handleFieldsChange({
							planModeApiProvider: action.arg as any,
							actModeApiProvider: action.arg as any,
						})
					}
					navigateToSettings("api-config")
					break

				case BannerActionType.ShowFeatureSettings:
					navigateToSettings("features")
					break

				case BannerActionType.InstallCli:
					StateServiceClient.installClineCli({}).catch((error) =>
						console.error("Failed to initiate CLI installation:", error),
					)
					break

				default:
					console.warn("Unknown banner action:", action.action)
			}
		},
		[handleFieldsChange, openRouterModels, navigateToSettings, navigateToSettingsModelPicker],
	)

	/**
	 * Dismissal handler - updates version tracking
	 */
	const handleBannerDismiss = useCallback((bannerId: string) => {
		// Hide immediately, without waiting for the persisted state round-trip.
		markBannerDismissedForSession(bannerId)
		setDismissedLocalBanners(getSessionDismissedBannerIds())

		// !! Do not continue use these version numbers or add new banners that don't have unique IDs. !!
		// Banner versions are **deprecated**. Going forward, we are tracking which banners have
		// been dismissed using the **banner ID**.
		if (bannerId.startsWith("info-banner")) {
			StateServiceClient.updateInfoBannerVersion({ value: 1 }).catch(console.error)
		} else if (bannerId.startsWith("new-model")) {
			StateServiceClient.updateModelBannerVersion({ value: 1 }).catch(console.error)
		} else if (bannerId.startsWith("cli-")) {
			StateServiceClient.updateCliBannerVersion({ value: 1 }).catch(console.error)
		} else {
			// Mark the banner as dismissed by its ID.
			StateServiceClient.dismissBanner({ value: bannerId }).catch(console.error)
		}
	}, [])

	/**
	 * Promotional banner for ClinePass. Shown until dismissed, and only while
	 * promotions are enabled and the user isn't already on ClinePass.
	 */
	const clinePassPromoBanner = useMemo((): BannerData | undefined => {
		if (
			!isClinePassEnabled ||
			isUsingClinePass ||
			isBannerDismissed(CLINE_PASS_PROMO_BANNER_ID) ||
			dismissedLocalBanners.has(CLINE_PASS_PROMO_BANNER_ID)
		) {
			return undefined
		}

		return {
			id: CLINE_PASS_PROMO_BANNER_ID,
			icon: <Sparkles className="size-4 text-[var(--vscode-charts-yellow)]" />,
			title: "Try ClinePass",
			description: (
				<div className="flex flex-col gap-2">
					<p className="m-0">
						A monthly subscription for the latest open-weights models, at much lower cost than paying for direct API
						access.
					</p>
					<div>
						<Button onClick={openSubscribePage} size="sm">
							Get ClinePass
						</Button>
					</div>
					<button
						className="w-fit cursor-pointer border-0 bg-transparent p-0 text-left text-xs text-[var(--vscode-textLink-foreground)] underline hover:text-[var(--vscode-textLink-activeForeground,var(--vscode-textLink-foreground))]"
						onClick={() => void switchToClinePassProvider()}
						type="button">
						Switch to ClinePass provider to access subscription.
					</button>
				</div>
			),
			onDismiss: () => handleBannerDismiss(CLINE_PASS_PROMO_BANNER_ID),
		}
	}, [
		isClinePassEnabled,
		isUsingClinePass,
		isBannerDismissed,
		dismissedLocalBanners,
		openSubscribePage,
		switchToClinePassProvider,
		handleBannerDismiss,
	])

	/**
	 * Build array of active banners for carousel
	 * Combines hardcoded banners (bannerConfig) with dynamic banners from extension state
	 */
	const activeBanners = useMemo(() => {
		// Start with the hardcoded banners (bannerConfig)
		const hardcodedBanners = bannerConfig.map((banner) =>
			convertBannerData(banner, {
				onAction: handleBannerAction,
				onDismiss: handleBannerDismiss,
			}),
		)

		// Add banners from extension state (if any)
		const extensionStateBanners = (banners ?? [])
			.filter((banner) => !isClineCommercialBanner(banner))
			.map((banner) =>
				convertBannerData(banner, {
					onAction: handleBannerAction,
					onDismiss: handleBannerDismiss,
				}),
			)

		// ClinePass promo leads, then extension state banners, then hardcoded banners
		return [...(clinePassPromoBanner ? [clinePassPromoBanner] : []), ...extensionStateBanners, ...hardcodedBanners]
	}, [bannerConfig, banners, clineUser, handleBannerAction, handleBannerDismiss, clinePassPromoBanner, isClineCommercialBanner])

	return (
		<div className="flex flex-col flex-1 w-full min-h-0 p-0 m-0">
			<WhatsNewModal
				onBannerAction={handleBannerAction}
				onClose={handleCloseWhatsNewModal}
				open={showWhatsNewModal}
				version={version}
				welcomeBanners={visibleWelcomeBanners}
			/>
			<div className="overflow-y-auto flex flex-col pb-2.5">
				<HomeHeader shouldShowQuickWins={shouldShowQuickWins} />
				{!showWhatsNewModal && (
					<>
						<BannerCarousel banners={activeBanners} />
						{cloudSessionsEnabled && <RunningCloudTasks />}
						{!shouldShowQuickWins && taskHistory.length > 0 && <HistoryPreview showHistoryView={showHistoryView} />}
						{/* Quick launch worktree button */}
						{isGitRepo && worktreesEnabled?.featureFlag && worktreesEnabled?.user && (
							<div className="flex flex-col items-center gap-3 mt-2 mb-4 px-5">
								{/* TODO: Re-enable once worktree creation is stable
								<Tooltip>
									<TooltipTrigger asChild>
										<button
											className="flex items-center gap-2 px-4 py-2 rounded-full border border-[var(--vscode-foreground)]/30 text-[var(--vscode-foreground)] bg-transparent hover:bg-[var(--vscode-list-hoverBackground)] active:opacity-80 text-sm font-medium cursor-pointer"
											onClick={() => setShowCreateWorktreeModal(true)}
											type="button">
											<span className="codicon codicon-empty-window"></span>
											New Worktree Window
										</button>
									</TooltipTrigger>
									<TooltipContent side="top">
										Create a new git worktree and open it in a separate window. Great for running parallel
										Cline tasks.
									</TooltipContent>
								</Tooltip>
								*/}
								{currentWorktree && (
									<Tooltip>
										<TooltipTrigger asChild>
											<button
												className="flex flex-col items-center gap-0.5 text-xs text-[var(--vscode-descriptionForeground)] hover:text-[var(--vscode-foreground)] cursor-pointer bg-transparent border-none p-1 rounded"
												onClick={handleWorktreeClick}
												type="button">
												<div className="flex items-center gap-1.5 text-xs">
													<GitBranch className="w-3 h-3 stroke-[2.5] flex-shrink-0" />
													<span className="break-all text-center">
														<span className="font-semibold">Current:</span>{" "}
														{currentWorktree.branch || "detached HEAD"}
													</span>
												</div>
												<span className="break-all text-center max-w-[300px]">
													{currentWorktree.path}
												</span>
											</button>
										</TooltipTrigger>
										<TooltipContent side="bottom">
											View and manage git worktrees. Great for running parallel Cline tasks.
										</TooltipContent>
									</Tooltip>
								)}
							</div>
						)}
					</>
				)}
			</div>
			<SuggestedTasks shouldShowQuickWins={shouldShowQuickWins} />
			{cloudSessionsEnabled && isVisible && (
				<div className="mt-auto pt-2">
					<TaskTargetPanel />
				</div>
			)}

			{/* Quick launch worktree modal */}
			<CreateWorktreeModal
				onClose={() => setShowCreateWorktreeModal(false)}
				open={showCreateWorktreeModal}
				openAfterCreate={true}
			/>
		</div>
	)
}
