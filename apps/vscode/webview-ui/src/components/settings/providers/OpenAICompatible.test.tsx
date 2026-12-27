import { ApiFormat } from "@shared/proto/cline/models"
import { act, fireEvent, render, screen } from "@testing-library/react"
import type { ChangeEventHandler, ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { OpenAICompatibleProvider } from "./OpenAICompatible"

const mocks = vi.hoisted(() => ({
	checkboxChange: vi.fn(),
	commitSelection: vi.fn(),
	handleFieldChange: vi.fn(),
	handleModeFieldChange: vi.fn(),
	refreshOpenAiModels: vi.fn(),
	useDynamicProviderSelection: vi.fn(),
	useExtensionState: vi.fn(),
	useProviderConfig: vi.fn(),
	write: vi.fn(),
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: mocks.useExtensionState,
}))

vi.mock("@/hooks/useDynamicProviderSelection", () => ({
	useDynamicProviderSelection: mocks.useDynamicProviderSelection,
}))

vi.mock("@/hooks/useProviderConfig", () => ({
	fromProtobufProviderModelOverrides: (overrides: Record<string, unknown> | undefined) =>
		overrides ? { ...overrides } : undefined,
	useProviderConfig: mocks.useProviderConfig,
}))

vi.mock("@/services/grpc-client", () => ({
	ModelsServiceClient: {
		refreshOpenAiModels: mocks.refreshOpenAiModels,
	},
}))

vi.mock("../utils/useApiConfigurationHandlers", () => ({
	useApiConfigurationHandlers: () => ({
		handleFieldChange: mocks.handleFieldChange,
		handleModeFieldChange: mocks.handleModeFieldChange,
	}),
}))

vi.mock("@radix-ui/react-tooltip", () => ({
	TooltipContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
	TooltipTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

vi.mock("@/components/ui/tooltip", () => ({
	Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeButton: ({ children, disabled, onClick }: { children?: ReactNode; disabled?: boolean; onClick?: () => void }) => (
		<button disabled={disabled} onClick={onClick} type="button">
			{children}
		</button>
	),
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
	VSCodeOption: ({ children, value }: { children?: ReactNode; value?: string }) => <option value={value}>{children}</option>,
	VSCodeCheckbox: ({
		checked,
		children,
		onChange,
	}: {
		checked?: boolean
		children?: ReactNode
		onChange?: ChangeEventHandler<HTMLInputElement>
	}) => {
		mocks.checkboxChange(onChange)
		return (
			<label>
				<input checked={checked} onChange={onChange} type="checkbox" />
				{children}
			</label>
		)
	},
}))

vi.mock("../common/ApiKeyField", () => ({
	ApiKeyField: ({
		initialValue,
		onChange,
		providerName,
	}: {
		initialValue?: string
		onChange: (value: string) => void
		providerName: string
	}) => (
		<input aria-label={`${providerName} API key`} onChange={(event) => onChange(event.target.value)} value={initialValue} />
	),
}))

vi.mock("../common/BaseUrlField", () => ({
	BaseUrlField: ({
		disabled,
		initialValue,
		label,
		onChange,
	}: {
		disabled?: boolean
		initialValue?: string
		label: string
		onChange: (value: string) => void
	}) => (
		<label>
			{label}
			<input
				aria-label={label}
				disabled={disabled}
				onChange={(event) => onChange(event.target.value)}
				value={initialValue ?? ""}
			/>
		</label>
	),
}))

vi.mock("../common/DebouncedTextField", () => ({
	DebouncedTextField: ({
		children,
		disabled,
		initialValue,
		onChange,
		placeholder,
	}: {
		children?: ReactNode
		disabled?: boolean
		initialValue?: string
		onChange: (value: string) => void
		placeholder?: string
	}) => (
		<label>
			{children}
			<input
				disabled={disabled}
				onChange={(event) => onChange(event.target.value)}
				placeholder={placeholder}
				value={initialValue ?? ""}
			/>
		</label>
	),
}))

vi.mock("../common/ModelInfoView", () => ({ ModelInfoView: () => null }))
vi.mock("../ReasoningEffortSelector", () => ({ default: () => null }))

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise
	})
	return { promise, resolve }
}

function renderProvider() {
	return render(<OpenAICompatibleProvider currentMode="act" providerId="custom-openai" showModelOptions={false} />)
}

function setCommittedSelection(overrides: Record<string, unknown>, modelInfo: Record<string, unknown> = {}) {
	mocks.useProviderConfig.mockReturnValue({
		config: {
			actSelection: {
				providerId: "custom-openai",
				modelId: "custom-model",
				modelInfo: {
					contextWindow: 128_000,
					inputPrice: 0,
					maxTokens: -1,
					outputPrice: 0,
					temperature: 0,
					tiers: [],
					...modelInfo,
				},
				overrides,
			},
			apiKeyLength: 12,
			baseUrl: "http://localhost:1234/v1",
			headers: {},
			providerId: "custom-openai",
		},
		commitSelection: mocks.commitSelection,
		write: mocks.write,
	})
}

describe("OpenAICompatibleProvider", () => {
	beforeEach(() => {
		vi.useRealTimers()
		vi.clearAllMocks()
		mocks.commitSelection.mockResolvedValue(undefined)
		mocks.write.mockResolvedValue(undefined)
		mocks.refreshOpenAiModels.mockResolvedValue({ values: [] })
		mocks.useExtensionState.mockReturnValue({
			apiConfiguration: { azureApiVersion: "2025-04-01-preview", azureIdentity: false },
			remoteConfigSettings: undefined,
		})
		mocks.useDynamicProviderSelection.mockReturnValue({
			selectedModelId: "custom-model",
			selectedModelInfo: {
				contextWindow: 128_000,
				inputPrice: 0,
				maxTokens: -1,
				outputPrice: 0,
				temperature: 0,
			},
		})
		mocks.useProviderConfig.mockReturnValue({
			config: {
				apiKeyLength: 12,
				baseUrl: "http://localhost:1234/v1",
				headers: {},
				providerId: "custom-openai",
			},
			commitSelection: mocks.commitSelection,
			write: mocks.write,
		})
	})

	it("refreshes keyless endpoints and displays only the saved-key mask", async () => {
		renderProvider()

		await act(async () => {})

		expect(mocks.refreshOpenAiModels).toHaveBeenCalledWith(
			expect.objectContaining({ baseUrl: "http://localhost:1234/v1", apiKey: "" }),
		)
		expect(screen.getByLabelText("OpenAI Compatible API key")).toHaveValue("••••••••••••")
	})

	it("persists base URL and API key edits made before config loads", async () => {
		// The initial provider-config read resolves asynchronously; edits made
		// in that window must still be written, not silently dropped.
		mocks.useProviderConfig.mockReturnValue({
			config: undefined,
			commitSelection: mocks.commitSelection,
			write: mocks.write,
		})
		renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByPlaceholderText("Enter base URL..."), {
			target: { value: "http://early.example:1234/v1" },
		})
		fireEvent.change(screen.getByLabelText("OpenAI Compatible API key"), { target: { value: "early-secret" } })

		expect(mocks.write).toHaveBeenCalledWith({ baseUrl: "http://early.example:1234/v1" })
		expect(mocks.write).toHaveBeenCalledWith({ apiKey: "early-secret" })
	})

	it("writes a newly entered API key without echoing a stored key into config", async () => {
		renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("OpenAI Compatible API key"), { target: { value: "new-secret" } })

		expect(mocks.write).toHaveBeenCalledWith({ apiKey: "new-secret" })
	})

	it("commits ordinary model selections without replacing overrides", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["listed-model"] })
		renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "listed-model",
			inheritOverridesFromModelId: "custom-model",
		})
	})

	it("routes built-in model selection through the host without a competing legacy config write", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["listed-model"] })
		render(<OpenAICompatibleProvider currentMode="act" providerId="openai" showModelOptions={false} />)
		await act(async () => {})
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "openai",
			modelId: "listed-model",
			inheritOverridesFromModelId: "custom-model",
		})
		expect(mocks.handleModeFieldChange).not.toHaveBeenCalled()
	})

	it("does not replace the destination model's persisted overrides when switching IDs", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		const source = { inputPrice: 3, outputPrice: 15 }
		const destination = { contextWindow: 256_000, inputPrice: 10, cacheWritesPrice: 12.5 }
		setCommittedSelection(source)
		// Model the host's existing replacement contract, with read-back pending.
		const stored: Record<string, Record<string, unknown>> = {
			"custom-model": { ...source },
			"listed-model": { ...destination },
		}
		const readBack = deferred<void>()
		mocks.commitSelection.mockImplementation((_mode, selection) => {
			if (selection.overridePatch) {
				const next = { ...stored[selection.modelId], ...selection.overridePatch.set }
				for (const field of selection.overridePatch.clearFields) delete next[field]
				stored[selection.modelId] = next
			} else if (selection.inheritOverridesFromModelId && !stored[selection.modelId]) {
				stored[selection.modelId] = { ...stored[selection.inheritOverridesFromModelId] }
			} else if (selection.overrides !== undefined) {
				stored[selection.modelId] = { ...selection.overrides }
			}
			return readBack.promise
		})
		renderProvider()
		await act(async () => {})
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		expect(stored["custom-model"]).toEqual(source)
		expect(stored["listed-model"]).toEqual(destination)
		await act(async () => readBack.resolve(undefined))
	})

	it("preserves unedited destination fields when an edit precedes selection read-back", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		setCommittedSelection({})
		const destination = { contextWindow: 256_000, inputPrice: 10, cacheWritesPrice: 12.5 }
		const stored: Record<string, Record<string, unknown>> = { "listed-model": { ...destination } }
		const readBack = deferred<void>()
		mocks.commitSelection.mockImplementation((_mode, selection) => {
			if (selection.overridePatch) {
				const next = { ...stored[selection.modelId], ...selection.overridePatch.set }
				for (const field of selection.overridePatch.clearFields) delete next[field]
				stored[selection.modelId] = next
			} else if (selection.inheritOverridesFromModelId && !stored[selection.modelId]) {
				stored[selection.modelId] = { ...stored[selection.inheritOverridesFromModelId] }
			} else if (selection.overrides !== undefined) {
				stored[selection.modelId] = { ...selection.overrides }
			}
			return readBack.promise
		})
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })
		expect(stored["listed-model"]).toEqual({ ...destination, temperature: 0.25 })
		await act(async () => readBack.resolve(undefined))
	})

	it("does not discard an explicit revert to the old visible value while a new model loads", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		setCommittedSelection({}, { temperature: 0 })
		const readBack = deferred<void>()
		mocks.commitSelection.mockReturnValue(readBack.promise)
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		const input = screen.getByLabelText<HTMLInputElement>("Temperature")
		fireEvent.change(input, { target: { value: "0.25" } })
		// The mocked field is controlled by initialValue, whereas the real
		// debounced field retains the locally typed text while saving.
		input.value = "0.25"
		fireEvent.change(input, { target: { value: "0" } })
		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "listed-model",
			overridePatch: { set: { temperature: 0 }, clearFields: [] },
		})
		await act(async () => readBack.resolve(undefined))
	})

	it("uses the pending destination as the inheritance source after rapid selections", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model", "third-model"] })
		setCommittedSelection({ inputPrice: 3 })
		const first = deferred<{ actSelection: { modelId: string; overrides: Record<string, unknown> } }>()
		const second = deferred<{ actSelection: { modelId: string; overrides: Record<string, unknown> } }>()
		mocks.commitSelection.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		renderProvider()
		await act(async () => {})
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "third-model" } })
		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "third-model",
			inheritOverridesFromModelId: "listed-model",
		})
		await act(async () => second.resolve({ actSelection: { modelId: "third-model", overrides: { inputPrice: 7 } } }))
		await act(async () => first.resolve({ actSelection: { modelId: "listed-model", overrides: { inputPrice: 10 } } }))
		fireEvent.click(screen.getByText("Model Configuration"))
		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })
		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "third-model",
			overridePatch: { set: { temperature: 0.25 }, clearFields: [] },
		})
	})

	it("carries the current user-authored overrides when only the model id changes", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		setCommittedSelection({ contextWindow: 1_300_000, inputPrice: 3, outputPrice: 15 })
		renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "listed-model",
			inheritOverridesFromModelId: "custom-model",
		})
	})

	it("keeps carried overrides as the base for edits made right after a model-id change", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		setCommittedSelection({ inputPrice: 3, outputPrice: 15 })
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })
		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })

		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "listed-model",
			overridePatch: { set: { temperature: 0.25 }, clearFields: [] },
		})
	})

	it("does not leak a pending Act model id into Plan edits after a mode switch", async () => {
		mocks.refreshOpenAiModels.mockResolvedValue({ values: ["custom-model", "listed-model"] })
		// The Act model-id commit stays unresolved across the mode switch.
		const actCommit = deferred<void>()
		mocks.commitSelection.mockReturnValueOnce(actCommit.promise)
		mocks.useProviderConfig.mockReturnValue({
			config: {
				actSelection: {
					providerId: "custom-openai",
					modelId: "custom-model",
					modelInfo: {
						contextWindow: 128_000,
						inputPrice: 0,
						maxTokens: -1,
						outputPrice: 0,
						temperature: 0,
						tiers: [],
					},
					overrides: { inputPrice: 3 },
				},
				planSelection: {
					providerId: "custom-openai",
					modelId: "plan-model",
					modelInfo: {
						contextWindow: 128_000,
						inputPrice: 0,
						maxTokens: -1,
						outputPrice: 0,
						temperature: 0,
						tiers: [],
					},
					overrides: { outputPrice: 5 },
				},
				apiKeyLength: 12,
				baseUrl: "http://localhost:1234/v1",
				headers: {},
				providerId: "custom-openai",
			},
			commitSelection: mocks.commitSelection,
			write: mocks.write,
		})
		const view = render(<OpenAICompatibleProvider currentMode="act" providerId="custom-openai" showModelOptions={false} />)
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "listed-model" } })

		view.rerender(<OpenAICompatibleProvider currentMode="plan" providerId="custom-openai" showModelOptions={false} />)
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))
		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })

		expect(mocks.commitSelection).toHaveBeenLastCalledWith("plan", {
			providerId: "custom-openai",
			modelId: "plan-model",
			overridePatch: { set: { temperature: 0.25 }, clearFields: [] },
		})

		await act(async () => {
			actCommit.resolve(undefined)
		})
	})

	it("keeps a mode's pending overrides across a round trip to the other mode", async () => {
		// The first Act override commit stays unresolved across both mode
		// switches, so Act's accumulator can never reseed from read-back.
		const actCommit = deferred<void>()
		mocks.commitSelection.mockReturnValueOnce(actCommit.promise)
		mocks.useProviderConfig.mockReturnValue({
			config: {
				actSelection: {
					providerId: "custom-openai",
					modelId: "custom-model",
					modelInfo: {
						contextWindow: 128_000,
						inputPrice: 0,
						maxTokens: -1,
						outputPrice: 0,
						temperature: 0,
						tiers: [],
					},
					overrides: { inputPrice: 3 },
				},
				planSelection: {
					providerId: "custom-openai",
					modelId: "plan-model",
					modelInfo: {
						contextWindow: 128_000,
						inputPrice: 0,
						maxTokens: -1,
						outputPrice: 0,
						temperature: 0,
						tiers: [],
					},
					overrides: { outputPrice: 5 },
				},
				apiKeyLength: 12,
				baseUrl: "http://localhost:1234/v1",
				headers: {},
				providerId: "custom-openai",
			},
			commitSelection: mocks.commitSelection,
			write: mocks.write,
		})
		const view = render(<OpenAICompatibleProvider currentMode="act" providerId="custom-openai" showModelOptions={false} />)
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })

		view.rerender(<OpenAICompatibleProvider currentMode="plan" providerId="custom-openai" showModelOptions={false} />)
		await act(async () => {})
		view.rerender(<OpenAICompatibleProvider currentMode="act" providerId="custom-openai" showModelOptions={false} />)
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("Output Price / 1M tokens"), { target: { value: "20" } })

		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { outputPrice: 20 }, clearFields: [] },
		})

		await act(async () => {
			actCommit.resolve(undefined)
		})
	})

	it("does not turn a programmatic checkbox echo into a stored override", async () => {
		setCommittedSelection({}, { supportsImages: true })
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))
		const handler = mocks.checkboxChange.mock.calls.at(-1)?.[0]
		expect(handler).toBeDefined()
		act(() => handler({ target: { checked: true } }))
		expect(mocks.commitSelection).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole("checkbox", { name: "Supports Images" }))
		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { supportsVision: false }, clearFields: [] },
		})
	})

	it("persists only the edited vision field while preserving existing overrides", async () => {
		setCommittedSelection({
			apiFormat: ApiFormat.OPENAI_RESPONSES,
			cacheReadsPrice: 0.5,
			cacheWritesPrice: 0.75,
			capabilities: ["tools", "streaming"],
			outputPrice: 2,
		})
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.click(screen.getByRole("checkbox", { name: "Supports Images" }))

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { supportsVision: true }, clearFields: [] },
		})
	})

	it("persists a temperature edit without adding resolved defaults", async () => {
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { temperature: 0.25 }, clearFields: [] },
		})
	})

	it.each([
		["Context Window Size", "contextWindow", "64000", 64_000],
		["Max Output Tokens", "maxTokens", "4096", 4_096],
		["Output Price / 1M tokens", "outputPrice", "2.5", 2.5],
	] as const)("maps %s only to the %s override", async (label, key, input, expected) => {
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText(label), { target: { value: input } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { [key]: expected }, clearFields: [] },
		})
	})

	it("clears one override while preserving unrelated fields", async () => {
		setCommittedSelection({
			apiFormat: ApiFormat.OPENAI_RESPONSES,
			capabilities: ["tools", "streaming"],
			temperature: 0.4,
		})
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { clearFields: ["temperature"] },
		})
	})

	it("preserves apiFormat while editing pricing", async () => {
		setCommittedSelection({
			apiFormat: ApiFormat.OPENAI_RESPONSES,
			capabilities: ["tools"],
		})
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Input Price / 1M tokens"), { target: { value: "1.25" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { inputPrice: 1.25 }, clearFields: [] },
		})
	})

	it("sends a field clear when the final override is cleared", async () => {
		setCommittedSelection({ temperature: 0.4 })
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "" } })

		expect(mocks.commitSelection).toHaveBeenCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { clearFields: ["temperature"] },
		})
	})

	it("shows invalid-number feedback without committing", async () => {
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Max Output Tokens"), { target: { value: "80000o" } })

		expect(screen.getByRole("alert")).toHaveTextContent("Max Output Tokens must be a valid number.")
		expect(mocks.commitSelection).not.toHaveBeenCalled()
	})

	it("sends targeted patches for rapid edits", async () => {
		renderProvider()
		await act(async () => {})
		fireEvent.click(screen.getByText("Model Configuration"))

		fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.25" } })
		fireEvent.change(screen.getByLabelText("Input Price / 1M tokens"), { target: { value: "1.5" } })

		expect(mocks.commitSelection).toHaveBeenLastCalledWith("act", {
			providerId: "custom-openai",
			modelId: "custom-model",
			overridePatch: { set: { inputPrice: 1.5 }, clearFields: [] },
		})
	})

	it("debounces model refreshes triggered by base URL edits", async () => {
		vi.useFakeTimers()
		renderProvider()
		await act(async () => {})
		expect(mocks.refreshOpenAiModels).toHaveBeenCalledTimes(1)

		fireEvent.change(screen.getByDisplayValue("http://localhost:1234/v1"), {
			target: { value: "http://localhost:5678/v1" },
		})
		expect(mocks.refreshOpenAiModels).toHaveBeenCalledTimes(1)

		await act(async () => {
			vi.advanceTimersByTime(499)
		})
		expect(mocks.refreshOpenAiModels).toHaveBeenCalledTimes(1)

		await act(async () => {
			vi.advanceTimersByTime(1)
		})
		expect(mocks.refreshOpenAiModels).toHaveBeenCalledTimes(2)
	})

	it("ignores a stale model-list response", async () => {
		vi.useFakeTimers()
		const oldRequest = deferred<{ values: string[] }>()
		const newRequest = deferred<{ values: string[] }>()
		mocks.refreshOpenAiModels.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise)
		renderProvider()

		fireEvent.change(screen.getByDisplayValue("http://localhost:1234/v1"), {
			target: { value: "http://localhost:5678/v1" },
		})
		await act(async () => {
			vi.advanceTimersByTime(500)
		})

		await act(async () => {
			newRequest.resolve({ values: ["new-model"] })
		})
		expect(screen.getByRole("option", { name: "new-model" })).toBeInTheDocument()

		await act(async () => {
			oldRequest.resolve({ values: ["stale-model"] })
		})
		expect(screen.queryByRole("option", { name: "stale-model" })).not.toBeInTheDocument()
		expect(screen.getByRole("option", { name: "new-model" })).toBeInTheDocument()
	})

	it("cancels a pending debounced refresh when unmounted", async () => {
		vi.useFakeTimers()
		const view = renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByDisplayValue("http://localhost:1234/v1"), {
			target: { value: "http://localhost:5678/v1" },
		})
		view.unmount()
		await act(async () => {
			vi.advanceTimersByTime(500)
		})

		expect(mocks.refreshOpenAiModels).toHaveBeenCalledTimes(1)
	})

	it("restores Azure settings and remote-config locks", async () => {
		mocks.useExtensionState.mockReturnValue({
			apiConfiguration: { azureApiVersion: "2025-04-01-preview", azureIdentity: true },
			remoteConfigSettings: {
				azureApiVersion: "2025-04-01-preview",
				openAiBaseUrl: "https://managed.example/v1",
				openAiHeaders: { "x-managed": "true" },
			},
		})
		renderProvider()
		await act(async () => {})

		expect(screen.getByDisplayValue("http://localhost:1234/v1")).toBeDisabled()
		expect(screen.getByRole("button", { name: "Add Header" })).toBeDisabled()
		expect(screen.getByLabelText("Set Azure API version")).toBeDisabled()
		expect(screen.getByRole("checkbox", { name: "Use Azure Identity Authentication" })).toBeChecked()
	})

	it("writes editable Azure settings through the legacy handlers", async () => {
		renderProvider()
		await act(async () => {})

		fireEvent.change(screen.getByLabelText("Set Azure API version"), { target: { value: "2026-01-01" } })
		fireEvent.click(screen.getByRole("checkbox", { name: "Use Azure Identity Authentication" }))

		expect(mocks.handleFieldChange).toHaveBeenCalledWith("azureApiVersion", "2026-01-01")
		expect(mocks.handleFieldChange).toHaveBeenCalledWith("azureIdentity", true)
	})
})
