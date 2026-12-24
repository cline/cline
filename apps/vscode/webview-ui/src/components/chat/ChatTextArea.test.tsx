import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { StateServiceClient } from "@/services/grpc-client"
import ChatTextArea from "./ChatTextArea"

const mocks = vi.hoisted(() => ({
	supportsImages: true as boolean | undefined,
	selectedProvider: "anthropic",
	navigateToSettingsModelPicker: vi.fn(),
	cloudState: {} as Record<string, unknown>,
	planActShortcut: "Meta+Shift+a",
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({
		mode: "act",
		apiConfiguration: {},
		platform: "darwin",
		localWorkflowToggles: {},
		globalWorkflowToggles: {},
		remoteWorkflowToggles: {},
		remoteConfigSettings: undefined,
		navigateToSettingsModelPicker: mocks.navigateToSettingsModelPicker,
		mcpServers: [],
		...mocks.cloudState,
	}),
}))

vi.mock("@/context/PlatformContext", () => ({
	usePlatform: () => ({ togglePlanActKeys: mocks.planActShortcut }),
}))

vi.mock("@/hooks/useNormalizedApiConfiguration", () => ({
	useNormalizedApiConfiguration: () => ({
		selectedProvider: mocks.selectedProvider,
		selectedModelId: "text-only-model",
		selectedModelInfo: { supportsImages: mocks.supportsImages },
	}),
}))

vi.mock("@/services/grpc-client", () => ({
	FileServiceClient: {
		searchCommits: vi.fn(async () => ({ commits: [] })),
		searchFiles: vi.fn(async () => ({ results: [] })),
		getRelativePaths: vi.fn(async () => ({ paths: [] })),
		openImage: vi.fn(async () => ({})),
		openFile: vi.fn(async () => ({})),
	},
	StateServiceClient: {
		togglePlanActModeProto: vi.fn(async () => ({})),
	},
}))

vi.mock("../cline-rules/ClineRulesToggleModal", () => ({ default: () => <div data-testid="rules-toggle" /> }))
vi.mock("./ServersToggleModal", () => ({ default: () => <div data-testid="mcp-toggle" /> }))

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo="

function renderTextArea(selectedImages: string[] = []) {
	const setSelectedImages = vi.fn()
	render(
		<ChatTextArea
			activeQuote={null}
			inputValue=""
			onSelectFilesAndImages={vi.fn()}
			onSend={vi.fn()}
			placeholderText="Type a message"
			selectedFiles={[]}
			selectedImages={selectedImages}
			sendingDisabled={false}
			setInputValue={vi.fn()}
			setSelectedFiles={vi.fn()}
			setSelectedImages={setSelectedImages}
			shouldDisableFilesAndImages={false}
		/>,
	)
	return { textarea: screen.getByPlaceholderText("Type a message"), setSelectedImages }
}

describe("ChatTextArea Plan/Act shortcut", () => {
	beforeEach(() => {
		mocks.cloudState = {}
		mocks.planActShortcut = "Meta+Shift+a"
		vi.mocked(StateServiceClient.togglePlanActModeProto).mockClear()
		vi.stubGlobal(
			"ResizeObserver",
			class ResizeObserver {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
	})

	afterEach(() => {
		mocks.cloudState = {}
		mocks.planActShortcut = "Meta+Shift+a"
		vi.unstubAllGlobals()
	})

	it.each([
		["win32", "a", "a", "Ctrl+Shift+A", "ctrlKey", "metaKey"],
		["win32", "p", "a", "Ctrl+Shift+A", "ctrlKey", "metaKey"],
		["darwin", "a", "a", "CMD+Shift+A", "metaKey", "ctrlKey"],
		["linux", "p", "p", "Super+Shift+P", "metaKey", "ctrlKey"],
	])("uses the displayed shortcut on %s with configured key %s", async (platform, configuredKey, key, label, modifier, otherModifier) => {
		mocks.cloudState = { platform }
		mocks.planActShortcut = `Meta+Shift+${configuredKey}`
		const { textarea } = renderTextArea()
		fireEvent.keyDown(textarea, { key, shiftKey: true, [modifier]: true })
		expect(StateServiceClient.togglePlanActModeProto).toHaveBeenCalledTimes(1)

		fireEvent.keyDown(textarea, { key: configuredKey, shiftKey: true, [otherModifier]: true })
		expect(StateServiceClient.togglePlanActModeProto).toHaveBeenCalledTimes(1)

		const plan = screen.getByRole("switch", { name: "Plan" })
		fireEvent.mouseOver(plan)
		fireEvent.pointerMove(screen.getByTestId("mode-switch"), { pointerType: "mouse" })
		expect(await screen.findAllByText(label)).not.toHaveLength(0)
	})

	it("does not handle Ctrl+Shift+P on Windows when the configured key is P", () => {
		mocks.cloudState = { platform: "win32" }
		mocks.planActShortcut = "Meta+Shift+p"
		const { textarea } = renderTextArea()
		fireEvent.keyDown(textarea, { key: "p", shiftKey: true, ctrlKey: true })
		expect(StateServiceClient.togglePlanActModeProto).not.toHaveBeenCalled()
	})
})

function pasteImage(target: HTMLElement) {
	const file = new File(["png"], "screenshot.png", { type: "image/png" })
	return fireEvent.paste(target, {
		clipboardData: {
			items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
			getData: () => "",
		},
	})
}

describe("ChatTextArea model label", () => {
	beforeEach(() => {
		mocks.cloudState = {}
		mocks.selectedProvider = "anthropic"
		mocks.navigateToSettingsModelPicker.mockReset()
	})

	it("opens Local Models when the model runs on Ollama or LM Studio", () => {
		mocks.selectedProvider = "lmstudio"
		renderTextArea()
		fireEvent.click(screen.getByTitle("Open Local Models"))
		expect(mocks.navigateToSettingsModelPicker).toHaveBeenCalledWith({ targetSection: "local-models" })
	})

	it("shows the local provider, model, and local-only controls for a local task", () => {
		const { textarea } = renderTextArea()
		expect(screen.getByTitle("Open API Settings")).toHaveTextContent("anthropic:text-only-model")
		expect(screen.getByTestId("context-button")).toBeInTheDocument()
		expect(screen.getByTestId("mcp-toggle")).toBeInTheDocument()
		expect(screen.getByTestId("rules-toggle")).toBeInTheDocument()
		expect(screen.getByText(/Type @ for context/)).toBeInTheDocument()
		fireEvent.change(textarea, { target: { value: "@", selectionStart: 1 } })
		expect(screen.getByText("Problems")).toBeInTheDocument()
	})

	it.each([
		["a new task targets Cloud", { cloudSessionsEnabled: true, cloudTaskTarget: { target: "cloud" } }],
		["a cloud task is shown", { currentCloudTask: { sessionId: "ses-1", status: "running" } }],
	])("shows the cloud model and hides local-only controls when %s", (_case, cloudState) => {
		mocks.cloudState = { ...cloudState, cloudModelId: "anthropic/claude-sonnet-4.5" }
		const { textarea } = renderTextArea()
		expect(screen.getByTitle("Open API Settings")).toHaveTextContent("cline:anthropic/claude-sonnet-4.5")
		expect(screen.queryByTestId("mode-switch")).not.toBeInTheDocument()
		expect(screen.queryByTestId("context-button")).not.toBeInTheDocument()
		expect(screen.queryByTestId("mcp-toggle")).not.toBeInTheDocument()
		expect(screen.queryByTestId("rules-toggle")).not.toBeInTheDocument()
		expect(screen.getByTestId("files-button")).toBeInTheDocument()
		expect(screen.queryByText(/Type @ for context/)).not.toBeInTheDocument()
		fireEvent.change(textarea, { target: { value: "@", selectionStart: 1 } })
		expect(screen.queryByText("Problems")).not.toBeInTheDocument()
	})
})

describe("ChatTextArea image attachments vs. model capability", () => {
	beforeEach(() => {
		mocks.supportsImages = true
		mocks.cloudState = {}
		mocks.navigateToSettingsModelPicker.mockReset()
	})

	it("renders before optional cloud state has hydrated", () => {
		renderTextArea()

		expect(screen.getByPlaceholderText("Type a message")).toBeInTheDocument()
		expect(screen.getByTestId("mode-switch")).toBeInTheDocument()
	})

	it("still takes the image attach path on paste for a text-only model, without a refusal message", () => {
		mocks.supportsImages = false
		const { textarea } = renderTextArea()

		const notCanceled = pasteImage(textarea)

		expect(notCanceled).toBe(false) // preventDefault: the paste was handled as an image, not as text
		expect(screen.queryByText(/ignored/)).not.toBeInTheDocument()
	})

	it("badges attached images and offers a model switch when the model is text-only", () => {
		mocks.supportsImages = false
		renderTextArea([PNG_DATA_URL, PNG_DATA_URL])

		const notice = screen.getByTestId("images-unsupported-notice")
		expect(notice).toHaveTextContent("text-only-model doesn't support images, so the 2 attached images will be ignored.")
		expect(screen.getAllByTestId("image-unsupported-badge")).toHaveLength(2)

		// A native button, so keyboard users get Enter/Space activation without extra handlers.
		const chooseModel = screen.getByRole("button", { name: "Choose an image-capable model" })
		expect(chooseModel.tagName).toBe("BUTTON")
		fireEvent.click(chooseModel)
		expect(mocks.navigateToSettingsModelPicker).toHaveBeenCalledWith({ targetSection: "api-config" })
	})

	it("uses singular wording for one image", () => {
		mocks.supportsImages = false
		renderTextArea([PNG_DATA_URL])

		expect(screen.getByTestId("images-unsupported-notice")).toHaveTextContent("the attached image will be ignored")
		expect(screen.getByTestId("images-unsupported-notice")).toHaveTextContent("or remove it.")
	})

	it("shows nothing extra when the model supports images", () => {
		renderTextArea([PNG_DATA_URL])

		expect(screen.queryByTestId("images-unsupported-notice")).not.toBeInTheDocument()
		expect(screen.queryByTestId("image-unsupported-badge")).not.toBeInTheDocument()
	})

	it("fails open when the model's image support is unknown", () => {
		mocks.supportsImages = undefined
		renderTextArea([PNG_DATA_URL])

		expect(screen.queryByTestId("images-unsupported-notice")).not.toBeInTheDocument()
	})

	it("shows nothing for a text-only model while no images are attached", () => {
		mocks.supportsImages = false
		renderTextArea()

		expect(screen.queryByTestId("images-unsupported-notice")).not.toBeInTheDocument()
	})
})
