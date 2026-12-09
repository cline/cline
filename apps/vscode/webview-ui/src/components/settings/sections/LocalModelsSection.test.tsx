import type { LocalModelsStatus } from "@cline/shared/browser"
import { LocalModelAction } from "@shared/proto/cline/models"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import LocalModelsSection from "./LocalModelsSection"

const mocks = vi.hoisted(() => ({
	getLocalModelsStatus: vi.fn(),
	updateLocalModel: vi.fn(),
	subscribeToLocalModelPulls: vi.fn(),
	writeProviderConfig: vi.fn(),
	commitModelSelection: vi.fn(),
	apiConfiguration: { actModeApiProvider: "cline" } as Record<string, string>,
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({
		apiConfiguration: mocks.apiConfiguration,
		mode: "act",
		planActSeparateModelsSetting: false,
	}),
}))

vi.mock("@/services/grpc-client", () => ({ ModelsServiceClient: mocks }))

vi.mock("@/hooks/useProviderConfig", () => ({
	useProviderConfig: () => ({ config: { apiKeyLength: 0 }, write: mocks.writeProviderConfig }),
}))

vi.mock("../common/BaseUrlField", () => ({
	BaseUrlField: ({ onChange }: { onChange: (value: string) => void }) => (
		<button onClick={() => onChange("http://other:11434")} type="button">
			Change server
		</button>
	),
}))

vi.mock("../common/ApiKeyField", () => ({ ApiKeyField: () => null }))

vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeLink: ({ children, href }: { children?: ReactNode; href?: string }) => <a href={href}>{children}</a>,
}))

const status: LocalModelsStatus = {
	runtime: "ollama",
	hardware: {
		platform: "darwin",
		arch: "arm64",
		cpuModel: "Apple M4 Max",
		cpuCores: 16,
		totalMemoryGb: 64,
		unifiedMemory: true,
		gpus: [],
	},
	runtimes: {
		ollama: { reachable: true, installed: true },
		lmstudio: { reachable: false, installed: false },
	},
	baseUrl: "",
	reachable: true,
	installed: [
		{
			name: "qwen3.8:27b",
			sizeBytes: 18e9,
			parameterSize: "27B",
			quantization: "Q4_K_M",
			capabilities: ["tools"],
			contextLength: 262144,
			deletable: true,
		},
	],
	running: [],
	activePulls: [],
}

describe("LocalModelsSection", () => {
	let sendPullProgress: (event: { value: string }) => void

	beforeEach(() => {
		vi.clearAllMocks()
		mocks.apiConfiguration = { actModeApiProvider: "cline" }
		mocks.getLocalModelsStatus.mockResolvedValue({ value: JSON.stringify(status) })
		mocks.updateLocalModel.mockResolvedValue({})
		mocks.writeProviderConfig.mockResolvedValue({})
		mocks.commitModelSelection.mockResolvedValue({})
		mocks.subscribeToLocalModelPulls.mockImplementation((_request, callbacks) => {
			sendPullProgress = callbacks.onResponse
			return () => {}
		})
	})

	it("loads a downloaded model, then switches both modes to it", async () => {
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		expect(await screen.findByText("Apple M4 Max · 16 cores · 64 GB unified memory")).toBeTruthy()
		expect(screen.getAllByText(/Runs well on this machine/).length).toBeGreaterThan(0)
		fireEvent.click(screen.getByRole("button", { name: "Use with Cline" }))

		await waitFor(() => expect(mocks.commitModelSelection).toHaveBeenCalledTimes(2))
		expect(mocks.updateLocalModel).toHaveBeenCalledWith(
			expect.objectContaining({
				runtime: "ollama",
				action: LocalModelAction.LOAD_LOCAL_MODEL,
				model: "qwen3.8:27b",
				contextWindow: 65536,
			}),
		)
		expect(mocks.writeProviderConfig).toHaveBeenCalledWith(
			expect.objectContaining({ providerId: "ollama", patch: expect.objectContaining({ contextWindow: 65536 }) }),
		)
		for (const mode of ["plan", "act"]) {
			expect(mocks.commitModelSelection).toHaveBeenCalledWith(
				expect.objectContaining({
					providerId: "ollama",
					mode,
					modelId: "qwen3.8:27b",
					// Overrides replace whatever is saved for the model, and Ollama doesn't need one.
					overrides: undefined,
				}),
			)
		}
		expect(mocks.updateLocalModel.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.commitModelSelection.mock.invocationCallOrder[0],
		)
	})

	it("unloads the model Cline was using before loading the next one", async () => {
		mocks.apiConfiguration = { actModeApiProvider: "ollama", actModeOllamaModelId: "qwen3:8b" }
		mocks.getLocalModelsStatus.mockResolvedValue({
			value: JSON.stringify({ ...status, installed: [...status.installed, { ...status.installed[0], name: "qwen3:8b" }] }),
		})
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		// The model in use has no Use with Cline button, so this is the other one.
		fireEvent.click(await screen.findByRole("button", { name: "Use with Cline" }))

		await waitFor(() => expect(mocks.commitModelSelection).toHaveBeenCalled())
		expect(mocks.updateLocalModel.mock.calls.map(([request]) => [request.action, request.runtime, request.model])).toEqual([
			[LocalModelAction.UNLOAD_LOCAL_MODEL, "ollama", "qwen3:8b"],
			[LocalModelAction.LOAD_LOCAL_MODEL, "ollama", "qwen3.8:27b"],
		])
	})

	it("sends the context window with the selection for LM Studio", async () => {
		mocks.getLocalModelsStatus.mockResolvedValue({
			value: JSON.stringify({
				...status,
				runtime: "lmstudio",
				runtimes: { ollama: { reachable: false, installed: false }, lmstudio: { reachable: true, installed: true } },
			}),
		})
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		fireEvent.click(await screen.findByRole("button", { name: "Use with Cline" }))

		await waitFor(() => expect(mocks.commitModelSelection).toHaveBeenCalledTimes(2))
		const { contextWindow } = mocks.updateLocalModel.mock.calls[0][0]
		expect(contextWindow).toBeGreaterThan(0)
		expect(mocks.commitModelSelection).toHaveBeenCalledWith(
			expect.objectContaining({ providerId: "lmstudio", overrides: expect.objectContaining({ contextWindow }) }),
		)
	})

	it("keeps the latest choice when an earlier model finishes loading after it", async () => {
		mocks.getLocalModelsStatus.mockResolvedValue({
			value: JSON.stringify({ ...status, installed: [...status.installed, { ...status.installed[0], name: "qwen3:8b" }] }),
		})
		let finishFirstLoad = () => {}
		mocks.updateLocalModel.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishFirstLoad = () => resolve({})
				}),
		)
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		const [earlier, latest] = await screen.findAllByRole("button", { name: "Use with Cline" })
		fireEvent.click(earlier)
		fireEvent.click(latest)
		await waitFor(() => expect(mocks.commitModelSelection).toHaveBeenCalledTimes(2))
		await act(async () => finishFirstLoad())

		const [, latestLoad] = mocks.updateLocalModel.mock.calls.map(([request]) => request.model)
		expect(mocks.commitModelSelection.mock.calls.map(([request]) => request.modelId)).toEqual([latestLoad, latestLoad])
	})

	it("loads and saves the context length picked for a model", async () => {
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		// Options run 16K, 32K, ... up to the model's 256K limit; index 3 is 128K.
		fireEvent.change(await screen.findByLabelText("Context length for qwen3.8:27b"), { target: { value: "3" } })
		fireEvent.click(screen.getByRole("button", { name: "Use with Cline" }))

		await waitFor(() => expect(mocks.commitModelSelection).toHaveBeenCalled())
		expect(mocks.updateLocalModel).toHaveBeenCalledWith(
			expect.objectContaining({ action: LocalModelAction.LOAD_LOCAL_MODEL, contextWindow: 131072 }),
		)
		expect(mocks.writeProviderConfig).toHaveBeenCalledWith(
			expect.objectContaining({ patch: expect.objectContaining({ contextWindow: 131072 }) }),
		)
	})

	it("downloads a model from a pasted Hugging Face link", async () => {
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		fireEvent.change(await screen.findByLabelText("Model name or Hugging Face link"), {
			target: { value: "https://huggingface.co/lmstudio-community/Qwen3-0.6B-GGUF" },
		})
		fireEvent.click(screen.getByRole("button", { name: "Download" }))

		expect(mocks.updateLocalModel).toHaveBeenCalledWith(
			expect.objectContaining({
				action: LocalModelAction.PULL_LOCAL_MODEL,
				model: "hf.co/lmstudio-community/Qwen3-0.6B-GGUF",
			}),
		)
		expect(await screen.findByText("hf.co/lmstudio-community/Qwen3-0.6B-GGUF")).toBeTruthy()
	})

	it("drops a read of the previous server that lands after the address changed", async () => {
		render(<LocalModelsSection renderSectionHeader={() => null} />)
		await screen.findByRole("button", { name: "Use with Cline" })

		// A read of the old server is still in flight when the address is saved.
		let finishOldRead = () => {}
		mocks.getLocalModelsStatus.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishOldRead = () => resolve({ value: JSON.stringify(status) })
				}),
		)
		fireEvent(window, new Event("focus"))
		mocks.getLocalModelsStatus.mockResolvedValue({ value: JSON.stringify({ ...status, installed: [] }) })

		fireEvent.click(screen.getByRole("button", { name: /^Server:/ }))
		fireEvent.click(screen.getByRole("button", { name: "Change server" }))
		expect(screen.queryByRole("button", { name: "Use with Cline" })).toBeNull()
		await screen.findByText("Recommended models")
		await act(async () => finishOldRead())

		expect(screen.queryByRole("button", { name: "Use with Cline" })).toBeNull()
	})

	it("starts a download and shows its progress", async () => {
		render(<LocalModelsSection renderSectionHeader={() => null} />)

		fireEvent.click(await screen.findByRole("button", { name: "Download (19 GB)" }))
		expect(mocks.updateLocalModel).toHaveBeenCalledWith(
			expect.objectContaining({ action: LocalModelAction.PULL_LOCAL_MODEL, model: "inkling-2-mini:latest" }),
		)

		act(() =>
			sendPullProgress({
				value: JSON.stringify({
					runtime: "ollama",
					model: "inkling-2-mini:latest",
					status: "pulling",
					completed: 61,
					total: 100,
				}),
			}),
		)
		expect(screen.getByText("Downloading 61%")).toBeTruthy()
		expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy()
	})
})
