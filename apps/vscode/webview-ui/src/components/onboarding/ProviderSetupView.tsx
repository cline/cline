import type { Mode } from "@shared/storage/types"
import { isClineManagedProvider } from "@shared/utils/cline"
import { useEffect, useState } from "react"
import ClineLogoWhite from "@/assets/ClineLogoWhite"
import { ClineAuthStatus } from "@/components/account/ClineAuthStatus"
import { Button } from "@/components/ui/button"
import { useClineSignIn } from "@/context/ClineAuthContext"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { useClineProviderCapabilities } from "@/hooks/useClineProviderCapabilities"
import { StateServiceClient } from "@/services/grpc-client"
import { validateApiConfiguration } from "@/utils/validate"
import { TabButton } from "../mcp/configuration/McpConfigurationView"
import ApiOptions from "../settings/ApiOptions"

const ProviderSetupView = () => {
	const { apiConfiguration, mode, planActSeparateModelsSetting, setShowWelcome, hideAccount, hideSettings } =
		useExtensionState()
	const { canUseClineProvider } = useClineProviderCapabilities()
	const { isLoginLoading, authStatusMessage, handleSignIn } = useClineSignIn()
	const [currentMode, setCurrentMode] = useState<Mode>(mode)
	const [isSubmitting, setIsSubmitting] = useState(false)
	const [submitError, setSubmitError] = useState<string>()
	// Errors wait for the first Continue, so a fresh install does not open on one.
	const [showErrors, setShowErrors] = useState(false)

	const validationError = (["plan", "act"] as const)
		.map((checkedMode) => {
			const provider = checkedMode === "plan" ? apiConfiguration?.planModeApiProvider : apiConfiguration?.actModeApiProvider
			const error =
				!provider || isClineManagedProvider(provider)
					? "Choose a provider."
					: validateApiConfiguration(checkedMode, apiConfiguration)
			return error && planActSeparateModelsSetting ? `${checkedMode === "plan" ? "Plan" : "Act"}: ${error}` : error
		})
		.find(Boolean)

	useEffect(() => {
		StateServiceClient.captureOnboardingProgress({
			step: 0,
			action: "page_viewed",
			page: "byok_provider_config",
			userType: "byok",
		}).catch(console.error)
	}, [])

	const handleSubmit = async () => {
		setShowErrors(true)
		if (validationError || isSubmitting) {
			return
		}
		setIsSubmitting(true)
		setSubmitError(undefined)
		try {
			await StateServiceClient.setWelcomeViewCompleted({ value: true })
			setShowWelcome(false)
			hideAccount()
			hideSettings()
			StateServiceClient.captureOnboardingProgress({
				step: 0,
				action: "completed",
				page: "byok_provider_config",
				userType: "byok",
				completed: true,
			}).catch(console.error)
		} catch (error) {
			console.error("Failed to complete onboarding:", error)
			setSubmitError("Could not save setup. Please try again.")
		} finally {
			setIsSubmitting(false)
		}
	}

	return (
		<div className="fixed inset-0 overflow-auto px-5 py-8">
			<div className="mx-auto flex w-full max-w-lg flex-col gap-4">
				<ClineLogoWhite className="size-16 self-center shrink-0" />
				<div className="text-center">
					<h2 className="m-0 text-lg font-semibold">Welcome to Cline</h2>
					<p className="m-0 mt-1 text-description">Connect a model provider to get started.</p>
				</div>
				{planActSeparateModelsSetting && (
					<div className="flex">
						{(["plan", "act"] as const).map((tabMode) => (
							<TabButton isActive={currentMode === tabMode} key={tabMode} onClick={() => setCurrentMode(tabMode)}>
								{tabMode === "plan" ? "Plan Mode" : "Act Mode"}
							</TabButton>
						))}
					</div>
				)}
				<ApiOptions
					apiErrorMessage={showErrors ? validationError : undefined}
					currentMode={currentMode}
					isOnboarding
					showModelOptions
				/>
				{submitError && <p role="alert">{submitError}</p>}
				<Button disabled={isSubmitting} onClick={handleSubmit}>
					{isSubmitting ? "Saving..." : "Continue"}
				</Button>
				{/* Existing accounts still work until removal; the host closes onboarding on sign-in. */}
				{canUseClineProvider && (
					<>
						<p className="m-0 text-center text-sm text-description">
							Already have a Cline account?{" "}
							<button
								className="cursor-pointer border-0 bg-transparent p-0 text-link hover:underline disabled:cursor-not-allowed disabled:opacity-50"
								disabled={isLoginLoading}
								onClick={handleSignIn}
								type="button">
								Sign in
							</button>
						</p>
						<ClineAuthStatus message={authStatusMessage} />
					</>
				)}
			</div>
		</div>
	)
}

export default ProviderSetupView
