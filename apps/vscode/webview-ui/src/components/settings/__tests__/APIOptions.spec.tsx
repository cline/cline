import { ApiConfiguration } from "@shared/api"
import { clineProviderStageTitle } from "@shared/cline-provider-stage"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ExtensionStateContextProvider, useExtensionState } from "@/context/ExtensionStateContext"
import { useClinePassPromo } from "@/hooks/useClinePassPromo"
import { useProviderListings } from "@/hooks/useProviderListings"
import ApiOptions from "../ApiOptions"

vi.mock("@/hooks/useProviderListings", () => ({
	useProviderListings: vi.fn(() => ({ providers: [], isLoading: false, error: undefined, refresh: vi.fn() })),
}))

vi.mock("../providers/GenericProviderSettings", () => ({
	GenericProviderSettings: vi.fn((props) => <div data-testid="generic-provider-settings">{props.providerName}</div>),
}))

// ClinePassHint pulls in useClinePassPromo (auth context, grpc clients); these
// tests exercise provider forms, so keep the promo surface inert.
vi.mock("../providers/ClineProvider", () => ({ ClineProvider: () => <div data-testid="cline-provider-settings" /> }))

vi.mock("@/hooks/useClinePassPromo", () => ({
	CLINE_PASS_PROVIDER_ID: "cline-pass",
	useClinePassPromo: vi.fn(() => ({ isClinePassEnabled: false })),
}))

const mockProviderListings = (
	providers: Array<{ id: string; name: string; protocol: string; allowsCustomModelIds: boolean }>,
) => {
	vi.mocked(useProviderListings).mockReturnValue({ providers, isLoading: false, error: undefined, refresh: vi.fn() })
}

vi.mock("../../../context/ExtensionStateContext", async (importOriginal) => {
	const actual = await importOriginal()
	return {
		...(actual || {}),
		// your mocked methods
		useExtensionState: vi.fn(() => ({
			apiConfiguration: {
				planModeApiProvider: "requesty",
				actModeApiProvider: "requesty",
				requestyApiKey: "",
				planModeRequestyModelId: "",
				actModeRequestyModelId: "",
			},
			setApiConfiguration: vi.fn(),
			requestyModels: {},
			planActSeparateModelsSetting: false,
		})),
	}
})

const mockExtensionState = (
	apiConfiguration: Partial<ApiConfiguration>,
	clineProviderStage?: { stage: "paused" | "warning" | "removed" },
) => {
	vi.mocked(useExtensionState).mockReturnValue({
		apiConfiguration,
		clineProviderStage,
		setApiConfiguration: vi.fn(),
		requestyModels: {},
		planActSeparateModelsSetting: false,
		// Provider model-list context read by useProviderModels. Static-list
		// providers render their model <select> from this map, so seed the
		// providers exercised here with the model id each test expects.
		providerModelsByProvider: {
			fireworks: {
				models: { "accounts/fireworks/models/kimi-k2p5": { supportsPromptCache: false } },
				defaultModelId: "accounts/fireworks/models/kimi-k2p5",
			},
			nebius: {
				models: { "Qwen/Qwen2.5-32B-Instruct-fast": { supportsPromptCache: false } },
				defaultModelId: "Qwen/Qwen2.5-32B-Instruct-fast",
			},
		},
		startProviderModelsRequest: vi.fn(),
		applyProviderModelsResponse: vi.fn(),
	} as any)
}

describe("ApiOptions Component", () => {
	vi.clearAllMocks()
	const mockPostMessage = vi.fn()

	beforeEach(() => {
		//@ts-expect-error - vscode is not defined in the global namespace in test environment
		global.vscode = { postMessage: mockPostMessage }
		vi.mocked(useProviderListings).mockReturnValue({ providers: [], isLoading: false, error: undefined, refresh: vi.fn() })
		mockExtensionState({
			planModeApiProvider: "requesty",
			actModeApiProvider: "requesty",
		})
	})

	it.each([
		[undefined, true],
		["paused", true],
		["warning", true],
		["removed", false],
	] as const)("shows Cline providers when stage is %s: %s", (stage, visible) => {
		mockExtensionState({ planModeApiProvider: "requesty", actModeApiProvider: "requesty" }, stage && { stage })
		mockProviderListings(
			[
				{ id: "cline", name: "Cline Usage-Billing" },
				{ id: "cline-pass", name: "ClinePass" },
				{ id: "requesty", name: "Requesty" },
			].map((provider) => ({ ...provider, protocol: "openai-chat", allowsCustomModelIds: false })),
		)

		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={false} />
			</ExtensionStateContextProvider>,
		)
		fireEvent.focus(screen.getByTestId("provider-selector-input"))

		expect(screen.getByTestId("provider-option-requesty")).toBeInTheDocument()
		expect(!!screen.queryByTestId("provider-option-cline")).toBe(visible)
		expect(!!screen.queryByTestId("provider-option-cline-pass")).toBe(visible)
	})

	it.each([undefined, "cline", "cline-pass"] as const)("shows only provider selection for onboarding with %s", (provider) => {
		mockExtensionState({ planModeApiProvider: provider, actModeApiProvider: provider })
		vi.mocked(useClinePassPromo).mockReturnValue({ isClinePassEnabled: true } as any)
		mockProviderListings([
			{ id: "cline", name: "Cline Usage-Billing", protocol: "openai-chat", allowsCustomModelIds: false },
			{ id: "cline-pass", name: "ClinePass", protocol: "openai-chat", allowsCustomModelIds: false },
		])
		const { container } = render(<ApiOptions currentMode="plan" isOnboarding showModelOptions />)

		expect(screen.getByTestId("provider-selector-input")).toHaveValue("")
		expect(container).not.toHaveTextContent(/ClinePass|Usage-Billing|Sign in|API Key|Custom Headers/)
		expect(screen.queryByTestId("cline-pass-settings-hint")).not.toBeInTheDocument()
		fireEvent.focus(screen.getByTestId("provider-selector-input"))
		expect(screen.queryByTestId("provider-option-cline")).not.toBeInTheDocument()
		expect(screen.queryByTestId("provider-option-cline-pass")).not.toBeInTheDocument()
		vi.mocked(useClinePassPromo).mockReturnValue({ isClinePassEnabled: false } as any)
	})

	it.each(["cline", "cline-pass"] as const)("does not render %s settings after removal", (provider) => {
		mockExtensionState({ planModeApiProvider: provider, actModeApiProvider: provider }, { stage: "removed" })
		const { container } = render(<ApiOptions currentMode="plan" showModelOptions />)

		expect(container).not.toHaveTextContent(/Sign Up with Cline|View account|ClinePass subscription/)
		expect(screen.queryByTestId("cline-provider-settings")).not.toBeInTheDocument()
		expect(screen.getByRole("note")).toHaveTextContent(
			`${clineProviderStageTitle("removed")}. Choose another provider to continue.`,
		)
	})

	it("renders Requesty API Key input", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		const apiKeyInput = screen.getByPlaceholderText("Enter API Key...")
		expect(apiKeyInput).toBeInTheDocument()
	})

	it("renders Requesty Model ID input", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		const modelIdInput = screen.getByPlaceholderText("Search and select a model...")
		expect(modelIdInput).toBeInTheDocument()
	})

	it("renders only the dedicated form for openai-codex", () => {
		mockExtensionState({
			planModeApiProvider: "openai-codex",
			actModeApiProvider: "openai-codex",
		})

		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={false} />
			</ExtensionStateContextProvider>,
		)

		expect(screen.getByText("Sign in to OpenAI Codex")).toBeInTheDocument()
		expect(screen.queryByTestId("generic-provider-settings")).not.toBeInTheDocument()
		expect(screen.queryByText("Custom Headers")).not.toBeInTheDocument()
	})

	it("renders OpenAI through the generic provider form, not the OpenAI-compatible form", () => {
		mockExtensionState({
			planModeApiProvider: "openai-native",
			actModeApiProvider: "openai-native",
		})

		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={false} />
			</ExtensionStateContextProvider>,
		)

		expect(screen.getByTestId("generic-provider-settings")).toHaveTextContent("OpenAI")
		expect(screen.queryByText("Custom Headers")).not.toBeInTheDocument()
	})

	it("renders the OpenAI-compatible form for custom/unknown catalog providers", () => {
		vi.mocked(useProviderListings).mockReturnValue({
			providers: [
				{
					allowsCustomModelIds: true,
					id: "future-simple-provider",
					name: "Future Simple Provider",
					protocol: "openai-chat",
				},
			],
			isLoading: false,
			error: undefined,
			refresh: vi.fn(),
		})
		mockExtensionState({
			planModeApiProvider: "future-simple-provider" as any,
			actModeApiProvider: "future-simple-provider" as any,
		})

		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)

		// Custom/unknown providers use the richer OpenAI-compatible form (Base
		// URL, Custom Headers, Model Configuration, Reasoning Effort) rather than
		// the simpler generic settings form.
		expect(screen.getByText("Custom Headers")).toBeInTheDocument()
		expect(screen.queryByTestId("generic-provider-settings")).not.toBeInTheDocument()
	})
})

describe("ApiOptions Component", () => {
	vi.clearAllMocks()
	const mockPostMessage = vi.fn()

	beforeEach(() => {
		//@ts-expect-error - vscode is not defined in the global namespace in test environment
		global.vscode = { postMessage: mockPostMessage }
		mockExtensionState({
			planModeApiProvider: "together",
			actModeApiProvider: "together",
		})
	})

	it("renders Together generic provider settings", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)

		expect(screen.getByTestId("generic-provider-settings")).toHaveTextContent("Together")
	})
})

describe("ApiOptions Component", () => {
	vi.clearAllMocks()
	const mockPostMessage = vi.fn()

	beforeEach(() => {
		//@ts-expect-error - vscode is not defined in the global namespace in test environment
		global.vscode = { postMessage: mockPostMessage }

		mockProviderListings([{ id: "fireworks", name: "Fireworks", protocol: "openai-chat", allowsCustomModelIds: false }])
		mockExtensionState({
			planModeApiProvider: "fireworks",
			actModeApiProvider: "fireworks",
			fireworksApiKey: "",
			planModeFireworksModelId: "",
			actModeFireworksModelId: "",
			fireworksModelMaxCompletionTokens: 2000,
			fireworksModelMaxTokens: 4000,
		})
	})

	it("renders Fireworks generic provider settings", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		expect(screen.getByTestId("generic-provider-settings")).toHaveTextContent("Fireworks")
	})
})

describe("OpenApiInfoOptions", () => {
	const mockPostMessage = vi.fn()

	beforeEach(() => {
		vi.clearAllMocks()
		//@ts-expect-error - vscode is not defined in the global namespace in test environment
		global.vscode = { postMessage: mockPostMessage }
		mockExtensionState({
			planModeApiProvider: "openai",
			actModeApiProvider: "openai",
		})
	})

	it("renders OpenAI Supports Images input", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		fireEvent.click(screen.getByText("Model Configuration"))
		const apiKeyInput = screen.getByText("Supports Images")
		expect(apiKeyInput).toBeInTheDocument()
	})

	it("renders OpenAI Context Window Size input", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		fireEvent.click(screen.getByText("Model Configuration"))
		const orgIdInput = screen.getByText("Context Window Size")
		expect(orgIdInput).toBeInTheDocument()
	})

	it("renders OpenAI Max Output Tokens input", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		fireEvent.click(screen.getByText("Model Configuration"))
		const modelInput = screen.getByText("Max Output Tokens")
		expect(modelInput).toBeInTheDocument()
	})
})

describe("ApiOptions Component", () => {
	vi.clearAllMocks()
	const mockPostMessage = vi.fn()

	beforeEach(() => {
		//@ts-expect-error - vscode is not defined in the global namespace in test environment
		global.vscode = { postMessage: mockPostMessage }

		mockProviderListings([{ id: "nebius", name: "Nebius", protocol: "openai-chat", allowsCustomModelIds: false }])
		mockExtensionState({
			planModeApiProvider: "nebius",
			actModeApiProvider: "nebius",
			nebiusApiKey: "",
		})
	})

	it("renders Nebius generic provider settings", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiOptions currentMode="plan" showModelOptions={true} />
			</ExtensionStateContextProvider>,
		)
		expect(screen.getByTestId("generic-provider-settings")).toHaveTextContent("Nebius")
	})
})
