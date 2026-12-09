import type { ProviderConfigResponse } from "@shared/proto/cline/models"
import { ApiFormat } from "@shared/proto/cline/models"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ChangeEventHandler, ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { useProviderConfig } from "@/hooks/useProviderConfig"
import { useProviderModels } from "@/hooks/useProviderModels"
import { GenericProviderSettings } from "./GenericProviderSettings"

const providerConfig = (config: Partial<ProviderConfigResponse>): ProviderConfigResponse => config as ProviderConfigResponse

vi.mock("@/hooks/useProviderModels", () => ({
	useProviderModels: vi.fn(),
}))

vi.mock("@/hooks/useProviderConfig", () => ({
	useProviderConfig: vi.fn(),
}))

// The reasoning effort selector reads the extension state for the current
// mode-specific reasoning effort value.
vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ apiConfiguration: {}, planActSeparateModelsSetting: false }),
}))

// Render the dropdown web components as native elements so value/change
// behavior is observable in jsdom. Other toolkit components stay real.
vi.mock("@vscode/webview-ui-toolkit/react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@vscode/webview-ui-toolkit/react")>()
	return {
		...actual,
		VSCodeDropdown: ({
			children,
			id,
			onChange,
			value,
			"aria-label": ariaLabel,
		}: {
			children?: ReactNode
			id?: string
			onChange?: ChangeEventHandler<HTMLSelectElement>
			value?: string
			"aria-label"?: string
		}) => (
			<select aria-label={ariaLabel} id={id} onChange={onChange} value={value}>
				{children}
			</select>
		),
		VSCodeOption: ({ children, value }: { children?: ReactNode; value?: string }) => (
			<option value={value}>{children}</option>
		),
	}
})

describe("GenericProviderSettings", () => {
	it("renders catalog-backed provider settings and commits full model selections", async () => {
		const commitSelection = vi.fn(async () => undefined)
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {
				"deepseek-chat": { name: "DeepSeek Chat", supportsPromptCache: true, contextWindow: 128_000 },
				"deepseek-reasoner": {
					name: "DeepSeek Reasoner",
					supportsPromptCache: true,
					contextWindow: 128_000,
					supportsReasoning: true,
				},
			},
			defaultModelId: "deepseek-chat",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: undefined,
			write,
			commitSelection,
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={true}
			/>,
		)

		expect(screen.getByLabelText("Model")).toHaveValue("deepseek-chat")
		expect(screen.queryByText("Reasoning Effort")).not.toBeInTheDocument()
		fireEvent.change(screen.getByLabelText("Model"), { target: { value: "deepseek-reasoner" } })

		await waitFor(() => expect(commitSelection).toHaveBeenCalledTimes(1))
		expect(commitSelection).toHaveBeenCalledWith("act", {
			providerId: "deepseek",
			modelId: "deepseek-reasoner",
		})
		expect(useProviderModels).toHaveBeenCalledWith("deepseek")
		expect(useProviderConfig).toHaveBeenCalledWith("deepseek", "act")
	})

	it("renders a reasoning effort selector when the selected model supports reasoning", () => {
		vi.mocked(useProviderModels).mockReturnValue({
			models: {
				"deepseek-reasoner": {
					name: "DeepSeek Reasoner",
					supportsPromptCache: true,
					contextWindow: 128_000,
					supportsReasoning: true,
				},
			},
			defaultModelId: "deepseek-reasoner",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: undefined,
			write: vi.fn(async () => undefined),
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={true}
			/>,
		)

		expect(screen.getByText("Reasoning Effort")).toBeInTheDocument()
	})

	it("shows saved API keys as masked and does not clear them on mount", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 12 }),
			write,
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		const apiKeyInput = screen.getByDisplayValue("••••••••••••")
		await new Promise((resolve) => setTimeout(resolve, 150))
		expect(write).not.toHaveBeenCalled()

		fireEvent.input(apiKeyInput, { target: { value: "new-secret" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "new-secret" }))
	})

	it("does not clear API keys while provider config is loading", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({ config: undefined, write, commitSelection: vi.fn() })

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		await new Promise((resolve) => setTimeout(resolve, 150))
		expect(write).not.toHaveBeenCalled()
	})

	it("does not save when provider config hydrates a saved API key", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({ config: undefined, write, commitSelection: vi.fn() })

		const { rerender } = render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		await new Promise((resolve) => setTimeout(resolve, 150))
		expect(write).not.toHaveBeenCalled()

		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 8 }),
			write,
			commitSelection: vi.fn(),
		})
		rerender(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		expect(screen.getByDisplayValue("••••••••")).toBeInTheDocument()
		await new Promise((resolve) => setTimeout(resolve, 150))
		expect(write).not.toHaveBeenCalled()
	})

	it("does not write a mask if config hydrates after a blurred edit", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({ config: undefined, write, commitSelection: vi.fn() })

		const { rerender } = render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		const apiKeyInput = screen.getByPlaceholderText("Enter API Key...")
		fireEvent.input(apiKeyInput, { target: { value: "partial-key" } })
		fireEvent.blur(apiKeyInput)

		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 8 }),
			write,
			commitSelection: vi.fn(),
		})
		rerender(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		await new Promise((resolve) => setTimeout(resolve, 150))
		expect(write).not.toHaveBeenCalledWith({ apiKey: "••••••••" })
		expect(write).not.toHaveBeenCalled()
	})

	it("still allows users to clear a saved API key", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 8 }),
			write,
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		fireEvent.input(screen.getByDisplayValue("••••••••"), { target: { value: "" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "" }))
	})

	it("does not persist mask characters when editing a saved API key", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 7 }),
			write,
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		fireEvent.input(screen.getByDisplayValue("•••••••"), { target: { value: "•••••••f" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "f" }), { timeout: 1_000 })
		expect(write).not.toHaveBeenCalledWith({ apiKey: "•••••••f" })
	})

	it("does not replace in-progress API key typing when saved key length rerenders", async () => {
		const write = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 0 }),
			write,
			commitSelection: vi.fn(),
		})

		const { rerender } = render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		const apiKeyInput = screen.getByPlaceholderText("Enter API Key...")
		fireEvent.focus(apiKeyInput)
		fireEvent.input(apiKeyInput, { target: { value: "max" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "max" }))

		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 3 }),
			write,
			commitSelection: vi.fn(),
		})
		rerender(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={false}
			/>,
		)

		expect(apiKeyInput).toHaveValue("max")

		fireEvent.input(apiKeyInput, { target: { value: "maxpaulus" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "maxpaulus" }))
		expect(write).not.toHaveBeenCalledWith({ apiKey: "lus" })
	})

	it("can render and update an optional base URL field through provider config", async () => {
		const write = vi.fn(async () => undefined)
		const refresh = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: {
				"gemini-3.1-pro-preview": {
					name: "Gemini 3.1 Pro Preview",
					supportsPromptCache: true,
					contextWindow: 1_000_000,
					apiFormat: ApiFormat.GEMINI_CHAT,
				},
			},
			defaultModelId: "gemini-3.1-pro-preview",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh,
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ baseUrl: "https://custom.example", apiKeyLength: 0 }),
			write,
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				baseUrlField={{
					label: "Use custom base URL",
					placeholder: "Default: https://generativelanguage.googleapis.com",
				}}
				currentMode="act"
				providerId="gemini"
				providerName="Gemini"
				showModelOptions={false}
			/>,
		)

		const baseUrlInput = screen.getByPlaceholderText("Default: https://generativelanguage.googleapis.com")
		fireEvent.input(baseUrlInput, { target: { value: "https://new.example" } })
		fireEvent.blur(baseUrlInput)

		await waitFor(() => expect(write).toHaveBeenCalledWith({ baseUrl: "https://new.example" }))
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))

		fireEvent.click(screen.getByText("Use custom base URL"))

		await waitFor(() => expect(write).toHaveBeenCalledWith({ baseUrl: "" }))
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
	})

	it("debounces model refreshes while typing and refreshes immediately on blur", async () => {
		const write = vi.fn(async () => undefined)
		const refresh = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: { "baseten-static": { name: "Baseten Static", supportsPromptCache: false, contextWindow: 128_000 } },
			defaultModelId: "baseten-static",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh,
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 0 }),
			write,
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="baseten"
				providerName="Baseten"
				showModelOptions={true}
			/>,
		)

		const apiKeyInput = screen.getByPlaceholderText("Enter API Key...")
		fireEvent.focus(apiKeyInput)
		fireEvent.input(apiKeyInput, { target: { value: "bt-" } })

		await waitFor(() => expect(write).toHaveBeenCalledWith({ apiKey: "bt-" }))
		// Still focused inside the 500ms refresh debounce window: no refresh yet.
		expect(refresh).not.toHaveBeenCalled()

		fireEvent.input(apiKeyInput, { target: { value: "bt-secret-key" } })
		await waitFor(() => expect(write).toHaveBeenLastCalledWith({ apiKey: "bt-secret-key" }))
		expect(refresh).not.toHaveBeenCalled()

		// Blurring flushes the pending refresh immediately.
		fireEvent.blur(apiKeyInput)
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
	})

	it("does not refresh on blur when nothing changed", () => {
		const refresh = vi.fn(async () => undefined)
		vi.mocked(useProviderModels).mockReturnValue({
			models: { "deepseek-chat": { name: "DeepSeek Chat", supportsPromptCache: false, contextWindow: 128_000 } },
			defaultModelId: "deepseek-chat",
			isLoading: false,
			isStale: false,
			error: undefined,
			refresh,
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 8 }),
			write: vi.fn(async () => undefined),
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="deepseek"
				providerName="DeepSeek"
				showModelOptions={true}
			/>,
		)

		const apiKeyInput = screen.getByPlaceholderText("Enter API Key...")
		fireEvent.focus(apiKeyInput)
		fireEvent.blur(apiKeyInput)

		expect(refresh).not.toHaveBeenCalled()
	})

	it("surfaces model refresh errors in the model picker", () => {
		vi.mocked(useProviderModels).mockReturnValue({
			models: {},
			defaultModelId: "",
			isLoading: false,
			isStale: false,
			error: "Baseten model refresh failed: HTTP 401",
			refresh: vi.fn(),
			fingerprint: "fingerprint",
		})
		vi.mocked(useProviderConfig).mockReturnValue({
			config: providerConfig({ apiKeyLength: 10 }),
			write: vi.fn(),
			commitSelection: vi.fn(),
		})

		render(
			<GenericProviderSettings
				allowsCustomIds={false}
				currentMode="act"
				providerId="baseten"
				providerName="Baseten"
				showModelOptions={true}
			/>,
		)

		expect(screen.getByRole("alert")).toHaveTextContent("Baseten model refresh failed: HTTP 401")
	})
})
