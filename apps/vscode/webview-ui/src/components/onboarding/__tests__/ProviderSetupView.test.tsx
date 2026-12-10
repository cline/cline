import type { ApiConfiguration } from "@shared/api"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import ApiOptions from "@/components/settings/ApiOptions"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { StateServiceClient } from "@/services/grpc-client"
import ProviderSetupView from "../ProviderSetupView"

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: vi.fn() }))
const handleSignIn = vi.fn()
vi.mock("@/context/ClineAuthContext", () => ({
	useClineSignIn: () => ({ isLoginLoading: false, authStatusMessage: null, handleSignIn }),
}))
vi.mock("@/components/settings/ApiOptions", () => ({
	default: vi.fn(() => <div>Provider configuration</div>),
}))
vi.mock("@/components/mcp/configuration/McpConfigurationView", () => ({
	TabButton: ({ children, onClick }: any) => <button onClick={onClick}>{children}</button>,
}))
// Only these two calls are mocked, so any settings write during setup would throw.
vi.mock("@/services/grpc-client", () => ({
	StateServiceClient: {
		setWelcomeViewCompleted: vi.fn(),
		captureOnboardingProgress: vi.fn(),
	},
}))

const setShowWelcome = vi.fn()
const hideAccount = vi.fn()
const hideSettings = vi.fn()
const configure = (
	apiConfiguration?: Partial<ApiConfiguration>,
	separate = false,
	stage: "paused" | "warning" | "removed" = "warning",
) => {
	vi.mocked(useExtensionState).mockReturnValue({
		apiConfiguration,
		clineProviderStage: { stage },
		mode: "act",
		planActSeparateModelsSetting: separate,
		setShowWelcome,
		hideAccount,
		hideSettings,
	} as any)
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.mocked(StateServiceClient.setWelcomeViewCompleted).mockResolvedValue({})
	vi.mocked(StateServiceClient.captureOnboardingProgress).mockResolvedValue({})
})

describe("ProviderSetupView", () => {
	it.each(["paused", "warning"] as const)("offers sign-in for existing accounts in the %s stage", (stage) => {
		configure(undefined, false, stage)
		render(<ProviderSetupView />)
		expect(screen.getByText(/Already have a Cline account\?/)).toBeInTheDocument()
		fireEvent.click(screen.getByRole("button", { name: "Sign in" }))
		expect(handleSignIn).toHaveBeenCalledOnce()
		expect(screen.queryByText(/sign up|create/i)).not.toBeInTheDocument()
	})

	it("offers no Cline sign-in after removal", () => {
		configure(undefined, false, "removed")
		render(<ProviderSetupView />)
		expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument()
		expect(screen.queryByText(/Already have a Cline account/)).not.toBeInTheDocument()
	})

	it.each([undefined, "cline", "cline-pass"] as const)("requires an external provider instead of %s", (provider) => {
		configure({ planModeApiProvider: provider, actModeApiProvider: provider })
		render(<ProviderSetupView />)

		expect(screen.getByRole("heading", { name: "Welcome to Cline" })).toBeInTheDocument()
		expect(screen.getByText("Connect a model provider to get started.")).toBeInTheDocument()
		expect(ApiOptions).toHaveBeenLastCalledWith(
			expect.objectContaining({ isOnboarding: true, showModelOptions: true }),
			expect.anything(),
		)
		expect(screen.queryByText(/ClinePass|Login to Cline|Get Started for Free/)).not.toBeInTheDocument()
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		expect(StateServiceClient.setWelcomeViewCompleted).not.toHaveBeenCalled()
	})

	it("holds the validation error until Continue, then blocks missing configuration and invalid API keys", () => {
		configure()
		const { rerender } = render(<ProviderSetupView />)
		expect(ApiOptions).toHaveBeenLastCalledWith(expect.objectContaining({ apiErrorMessage: undefined }), expect.anything())
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		expect(ApiOptions).toHaveBeenLastCalledWith(
			expect.objectContaining({ apiErrorMessage: "Choose a provider." }),
			expect.anything(),
		)
		expect(StateServiceClient.setWelcomeViewCompleted).not.toHaveBeenCalled()

		configure({ planModeApiProvider: "anthropic", actModeApiProvider: "anthropic", apiKey: "" })
		rerender(<ProviderSetupView />)
		expect(ApiOptions).toHaveBeenLastCalledWith(
			expect.objectContaining({ apiErrorMessage: expect.any(String) }),
			expect.anything(),
		)
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		expect(StateServiceClient.setWelcomeViewCompleted).not.toHaveBeenCalled()
	})

	it("requires both modes and lets users configure each separately", () => {
		configure({ planModeApiProvider: "cline", actModeApiProvider: "anthropic", apiKey: "test-key" }, true)
		render(<ProviderSetupView />)
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		expect(ApiOptions).toHaveBeenLastCalledWith(
			expect.objectContaining({ apiErrorMessage: "Plan: Choose a provider." }),
			expect.anything(),
		)
		expect(StateServiceClient.setWelcomeViewCompleted).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole("button", { name: "Plan Mode" }))
		expect(ApiOptions).toHaveBeenLastCalledWith(expect.objectContaining({ currentMode: "plan" }), expect.anything())
	})

	it("completes setup without changing an existing external configuration", async () => {
		configure({ planModeApiProvider: "anthropic", actModeApiProvider: "anthropic", apiKey: "test-key" })
		render(<ProviderSetupView />)
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		await waitFor(() => expect(setShowWelcome).toHaveBeenCalledWith(false))
		expect(StateServiceClient.setWelcomeViewCompleted).toHaveBeenCalledWith({ value: true })
		expect(hideAccount).toHaveBeenCalled()
		expect(hideSettings).toHaveBeenCalled()
	})

	it("stays in onboarding and allows retry if saving fails", async () => {
		vi.mocked(StateServiceClient.setWelcomeViewCompleted).mockRejectedValueOnce(new Error("offline"))
		configure({ planModeApiProvider: "anthropic", actModeApiProvider: "anthropic", apiKey: "test-key" })
		render(<ProviderSetupView />)
		fireEvent.click(screen.getByRole("button", { name: "Continue" }))
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not save setup")
		expect(setShowWelcome).not.toHaveBeenCalled()
		expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled()
	})
})
