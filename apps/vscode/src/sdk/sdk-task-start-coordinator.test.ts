import type { HistoryItem } from "@shared/HistoryItem"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { StateManager } from "@/core/storage/StateManager"
import { featureFlagsService } from "@/services/feature-flags"
import { CLINE_PROVIDER_REMOVED_MESSAGE } from "@/shared/cline-provider-stage"
import { isDirectory } from "@/utils/fs"
import { ClineProviderRemovedError } from "./cline-provider-gate"
import { PROVIDER_FAILURE_ERROR_TYPE, PROVIDER_FAILURE_PHASE } from "./provider-failure-telemetry"
import { SdkTaskStartCoordinator, type SdkTaskStartCoordinatorOptions } from "./sdk-task-start-coordinator"

vi.mock("@/shared/services/Logger", () => ({
	Logger: {
		error: vi.fn(),
		log: vi.fn(),
		warn: vi.fn(),
	},
}))

vi.mock("@/services/feature-flags", () => ({
	featureFlagsService: { getClineProviderStage: vi.fn() },
}))

vi.mock("@/utils/fs", () => ({
	isDirectory: vi.fn(),
}))

describe("SdkTaskStartCoordinator", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		// clearAllMocks keeps mockReturnValue; reset the stage so it cannot leak between tests.
		// The real stage is hardcoded to "removed"; default to an open one so unrelated tests keep their Cline fixtures.
		vi.mocked(featureFlagsService.getClineProviderStage).mockReturnValue({ stage: "paused" })
		vi.mocked(isDirectory).mockResolvedValue(false)
	})

	it("starts the session and sends the first prompt inside one tracked session start", async () => {
		const { coordinator, options } = makeCoordinator()
		let tracking = false
		options.sessions.trackSessionStart.mockImplementation(async (operation: () => Promise<unknown>) => {
			tracking = true
			try {
				return await operation()
			} finally {
				tracking = false
			}
		})
		const trackedCalls: string[] = []
		options.sessionConfigBuilder.build.mockImplementation(async () => {
			trackedCalls.push(`build:${tracking}`)
			return { providerId: "anthropic", modelId: "model", apiKey: "key" }
		})
		options.sessions.startNewSession.mockImplementation((startInput?: { config?: { sessionId?: string } }) => {
			trackedCalls.push(`start:${tracking}`)
			return { startResult: { sessionId: startInput?.config?.sessionId ?? "session-123" }, sdkHost: { send: vi.fn() } }
		})
		options.sessions.fireAndForgetSend.mockImplementation(() => {
			trackedCalls.push(`send:${tracking}`)
		})

		await coordinator.initTask("hello")

		// The mode is read when the config is built, so a toggle has to wait from
		// there until the session is active and its first turn is on its way.
		expect(trackedCalls).toEqual(["build:true", "start:true", "send:true"])
	})

	it("binds an approved execution after session start and before sending the first prompt", async () => {
		const { coordinator, options } = makeCoordinator()
		const order: string[] = []
		options.sessions.startNewSession.mockImplementation((startInput?: { config?: { sessionId?: string } }) => {
			order.push("start")
			return { startResult: { sessionId: startInput?.config?.sessionId ?? "session-123" }, sdkHost: { send: vi.fn() } }
		})
		options.sessions.fireAndForgetSend.mockImplementation(() => { order.push("send") })
		const onSessionStarted = vi.fn((sessionId: string) => order.push(`bind:${sessionId}`))

		await coordinator.initTask("approved work", undefined, undefined, undefined, undefined, onSessionStarted)

		expect(onSessionStarted).toHaveBeenCalledWith("session-123")
		expect(order).toEqual(["start", "bind:session-123", "send"])
	})

	it("stops the session and does not send the prompt when execution binding fails", async () => {
		const { coordinator, options } = makeCoordinator()
		const onSessionStarted = vi.fn(() => { throw new Error("binding rejected") })

		const result = await coordinator.initTask("must not run", undefined, undefined, undefined, undefined, onSessionStarted)

		expect(result).toBeUndefined()
		expect(options.sessions.endActiveSession).toHaveBeenCalledWith("developmentExecutionBindingFailed", { awaitStop: true })
		expect(options.sessions.fireAndForgetSend).not.toHaveBeenCalled()
	})


	it("revokes the binding and stops the session when startup fails after binding but before the first prompt", async () => {
		const { coordinator, options } = makeCoordinator()
		const onSessionStarted = vi.fn()
		const onSessionStartFailed = vi.fn()
		options.taskHistory.updateTaskHistoryItem.mockRejectedValue(new Error("history write failed"))

		const result = await coordinator.initTask("must not run", undefined, undefined, undefined, undefined, onSessionStarted, onSessionStartFailed)

		expect(result).toBeUndefined()
		expect(onSessionStarted).toHaveBeenCalledWith("session-123")
		expect(onSessionStartFailed).toHaveBeenCalledWith("session-123")
		expect(options.sessions.endActiveSession).toHaveBeenCalledWith("developmentExecutionStartFailed", { awaitStop: true })
		expect(options.sessions.fireAndForgetSend).not.toHaveBeenCalled()
	})

	it("initializes a new task, emits the task message, and sends the resolved prompt", async () => {
		const { coordinator, options, state } = makeCoordinator()

		const sessionId = await coordinator.initTask("hello @file", ["image.png"], ["a.ts"])

		expect(sessionId).toEqual(expect.any(String))
		expect(options.clearTask).toHaveBeenCalledOnce()
		expect(options.sessionConfigBuilder.build).toHaveBeenCalledWith({
			prompt: "hello @file",
			images: ["image.png"],
			files: ["a.ts"],
			historyItem: undefined,
			taskSettings: undefined,
			cwd: "/workspace",
			mode: "act",
		})
		expect(options.buildStartSessionInput).toHaveBeenCalledWith(
			expect.objectContaining({ providerId: "anthropic", modelId: "model", sessionId }),
			expect.objectContaining({
				prompt: "hello @file",
				images: ["image.png"],
				files: ["a.ts"],
				cwd: "/workspace",
				mode: "act",
			}),
		)
		expect(state.task?.taskId).toBe(sessionId)
		expect(options.taskHistory.updateTaskHistoryItem).toHaveBeenCalledWith(
			expect.objectContaining({ id: sessionId, task: "hello @file", modelId: "model" }),
		)
		// Attachments must be on the authoritative task message so the webview's
		// optimistic pending copy (which carries them) gets confirmed and cleared.
		expect(options.messages.appendAndEmit).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					type: "say",
					say: "task",
					text: "hello @file",
					images: ["image.png"],
					files: ["a.ts"],
				}),
			],
			{ type: "status", payload: { sessionId, status: "running" } },
		)
		expect(options.postStateToWebview).toHaveBeenCalledTimes(2)
		expect(options.messages.appendAndEmit.mock.invocationCallOrder[0]).toBeLessThan(
			options.sessions.startNewSession.mock.invocationCallOrder[0],
		)
		// The first state post carries the streaming TurnState to the webview (thinking
		// indicator) and must not wait for the potentially slow session startup.
		expect(options.postStateToWebview.mock.invocationCallOrder[0]).toBeLessThan(
			options.sessions.startNewSession.mock.invocationCallOrder[0],
		)
		expect(options.resolveContextMentions).toHaveBeenCalledWith("hello @file")
		expect(options.sessions.fireAndForgetSend).toHaveBeenCalledWith(
			expect.objectContaining({ send: expect.any(Function) }),
			sessionId,
			"resolved: hello @file",
			["image.png"],
			["a.ts"],
		)
	})

	it("omits images/files from the task message when the task has no attachments", async () => {
		const { coordinator, options } = makeCoordinator()

		await coordinator.initTask("plain text task")

		const [emitted] = options.messages.appendAndEmit.mock.calls[0][0] as [Record<string, unknown>]
		expect(emitted).toMatchObject({ type: "say", say: "task", text: "plain text task" })
		expect(emitted).not.toHaveProperty("images")
		expect(emitted).not.toHaveProperty("files")
	})

	it("emits a Cline auth error instead of starting when the cline provider has no token", async () => {
		const { coordinator, options } = makeCoordinator({ config: { providerId: "cline", modelId: "model", apiKey: "" } })

		const sessionId = await coordinator.initTask("needs auth")

		expect(sessionId).toBeUndefined()
		expect(options.emitClineAuthError).toHaveBeenCalledWith("needs auth")
		expect(options.captureProviderApiError).not.toHaveBeenCalled()
		expect(options.sessions.startNewSession).not.toHaveBeenCalled()
	})

	it("emits a Cline auth error instead of starting when ClinePass has no token", async () => {
		const { coordinator, options } = makeCoordinator({ config: { providerId: "cline-pass", modelId: "model", apiKey: "" } })

		const sessionId = await coordinator.initTask("needs clinepass auth")

		expect(sessionId).toBeUndefined()
		expect(options.emitClineAuthError).toHaveBeenCalledWith("needs clinepass auth")
		expect(options.captureProviderApiError).not.toHaveBeenCalled()
		expect(options.sessions.startNewSession).not.toHaveBeenCalled()
	})

	it.each([
		"cline",
		"cline-pass",
	])("blocks new %s tasks after retirement without touching auth or settings, and settles the turn", async (providerId) => {
		vi.mocked(featureFlagsService.getClineProviderStage).mockReturnValue({ stage: "removed" })
		const { coordinator, options, state } = makeCoordinator({ config: { providerId, modelId: "model", apiKey: "" } })

		const sessionId = await coordinator.initTask("new work")

		expect(sessionId).toBeUndefined()
		expect(options.sessions.startNewSession).not.toHaveBeenCalled()
		expect(options.emitClineAuthError).not.toHaveBeenCalled()
		// The prompt comes first so the chat renders the error below it, not as the task text.
		const emitted = options.messages.appendAndEmit.mock.calls.map(([messages]) => messages[0])
		expect(emitted).toEqual([
			expect.objectContaining({ say: "task", text: "new work" }),
			expect.objectContaining({ say: "error", text: CLINE_PROVIDER_REMOVED_MESSAGE }),
		])
		expect(emitted[1].ts).toBeGreaterThan(emitted[0].ts)
		// Without this the chat stays on Thinking + Cancel forever: nothing is running.
		expect(options.onStartBlocked).toHaveBeenCalledWith(state.task, {
			prompt: "new work",
			images: undefined,
			files: undefined,
		})
		expect(options.onStartBlocked.mock.invocationCallOrder[0]).toBeLessThan(
			options.postStateToWebview.mock.invocationCallOrder[0],
		)
	})

	it("keeps Cline tasks available during the warning stage", async () => {
		vi.mocked(featureFlagsService.getClineProviderStage).mockReturnValue({ stage: "warning" })
		const { coordinator, options } = makeCoordinator({ config: { providerId: "cline", modelId: "model", apiKey: "key" } })
		await coordinator.initTask("still works")
		expect(options.sessions.startNewSession).toHaveBeenCalled()
	})

	it("emits a plain chat error when session start fails (e.g. provider misconfigured)", async () => {
		const { coordinator, options, state } = makeCoordinator()
		const error = new Error("No model configured for provider openai")
		options.sessions.startNewSession.mockRejectedValue(error)

		const sessionId = await coordinator.initTask("do something")

		expect(sessionId).toBeUndefined()
		expect(options.emitClineAuthError).not.toHaveBeenCalled()
		expect(options.captureProviderApiError).toHaveBeenCalledWith({
			sessionId: state.task?.taskId,
			error,
			providerId: "anthropic",
			modelId: "model",
			errorType: PROVIDER_FAILURE_ERROR_TYPE.TASK_INIT,
			failurePhase: PROVIDER_FAILURE_PHASE.PREFLIGHT,
		})
		expect(state.task?.taskId).toEqual(expect.any(String))
		expect(options.messages.appendAndEmit).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					type: "say",
					say: "error",
					text: "Failed to start task: No model configured for provider openai",
				}),
			],
			{ type: "status", payload: { sessionId: state.task?.taskId, status: "error" } },
		)
		// One early post before session startup, one after the failure.
		expect(options.postStateToWebview).toHaveBeenCalledTimes(2)
	})

	it.each([true, false])("forwards task useAutoCondense=%s into SDK session config inputs", async (useAutoCondense) => {
		const { coordinator, options } = makeCoordinator()
		const taskSettings = { useAutoCondense }

		await coordinator.initTask("hello", undefined, undefined, undefined, taskSettings)

		expect(options.sessionConfigBuilder.build).toHaveBeenCalledWith(
			expect.objectContaining({
				taskSettings,
			}),
		)
		expect(options.buildStartSessionInput).toHaveBeenCalledWith(
			expect.any(Object),
			expect.objectContaining({
				taskSettings,
			}),
		)
	})

	it("reinitializes an existing task with preserved initial messages", async () => {
		vi.mocked(isDirectory).mockResolvedValue(true)
		const historyItem: HistoryItem = {
			id: "task-1",
			task: "old task",
			ts: 1,
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			cwdOnTaskInitialization: "/task-cwd",
		}
		const { coordinator, options, state, tempHost } = makeCoordinator({ historyItem })

		await coordinator.reinitExistingTaskFromId("task-1")

		expect(options.clearTask).toHaveBeenCalledOnce()
		expect(options.taskHistory.findHistoryItem).toHaveBeenCalledWith("task-1")
		expect(isDirectory).toHaveBeenCalledWith("/task-cwd")
		expect(options.getWorkspaceRoot).not.toHaveBeenCalled()
		expect(options.sessionConfigBuilder.build).toHaveBeenCalledWith({ cwd: "/task-cwd", mode: "act" })
		expect(options.createTempSessionHost).toHaveBeenCalledOnce()
		expect(options.loadInitialMessages).toHaveBeenCalledWith(tempHost, "task-1")
		expect(tempHost.dispose).toHaveBeenCalledWith("readMessages")
		expect(options.sessions.startNewSession).toHaveBeenCalledWith({
			config: expect.objectContaining({ providerId: "anthropic", modelId: "model" }),
			interactive: true,
			initialMessages: [{ role: "user", content: "hello" }],
			sessionMetadata: expect.objectContaining({
				title: "old task",
				modelId: "model",
			}),
		})
		expect(state.task?.taskId).toBe("session-123")
		expect(options.postStateToWebview).toHaveBeenCalledOnce()
	})

	it("falls back to the workspace root when a stored task cwd is unavailable", async () => {
		const historyItem: HistoryItem = {
			id: "task-1",
			task: "old task",
			ts: 1,
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			cwdOnTaskInitialization: "/missing-task-cwd",
		}
		const { coordinator, options } = makeCoordinator({ historyItem })

		await coordinator.reinitExistingTaskFromId("task-1")

		expect(isDirectory).toHaveBeenCalledWith("/missing-task-cwd")
		expect(options.getWorkspaceRoot).toHaveBeenCalledOnce()
		expect(options.sessionConfigBuilder.build).toHaveBeenCalledWith({ cwd: "/workspace", mode: "act" })
	})

	it("shows retirement guidance, not Cline sign-in, when a resume is blocked", async () => {
		const { coordinator, options } = makeCoordinator({
			config: { providerId: "cline-pass", modelId: "model", apiKey: "key" },
		})
		options.isClineManagedProviderActive.mockReturnValue(true)
		// The lifecycle owns the check; see sdk-session-lifecycle.test.ts.
		options.sessions.startNewSession.mockRejectedValue(new ClineProviderRemovedError())

		await coordinator.reinitExistingTaskFromId("task-1")

		expect(options.emitClineAuthError).not.toHaveBeenCalled()
		expect(options.messages.emitSessionEvents).toHaveBeenCalledWith(
			[expect.objectContaining({ text: CLINE_PROVIDER_REMOVED_MESSAGE })],
			expect.anything(),
		)
	})

	it("emits Cline auth errors when reinitialization fails due auth", async () => {
		const { coordinator, options } = makeCoordinator()
		options.sessionConfigBuilder.build.mockRejectedValue(new Error("missing api key"))
		options.isClineManagedProviderActive.mockReturnValue(true)

		await coordinator.reinitExistingTaskFromId("task-1")

		expect(options.emitClineAuthError).toHaveBeenCalledWith()
		expect(options.messages.emitSessionEvents).not.toHaveBeenCalled()
	})
})

function makeCoordinator(input: Partial<MakeCoordinatorInput> = {}) {
	const state: { task?: { taskId: string } } = {}
	const config = input.config ?? {
		providerId: "anthropic",
		modelId: "model",
		apiKey: "key",
	}
	const historyItem = input.historyItem ?? {
		id: "task-1",
		task: "old task",
		ts: 1,
		tokensIn: 0,
		tokensOut: 0,
		totalCost: 0,
	}
	const tempHost = {
		readMessages: vi.fn().mockResolvedValue([{ role: "user", content: "hello" }]),
		dispose: vi.fn().mockResolvedValue(undefined),
	}
	const sdkHost = {
		send: vi.fn(),
	}
	const options = {
		stateManager: {
			getGlobalSettingsKey: vi.fn(() => input.mode ?? "act"),
		} as unknown as StateManager,
		sessions: {
			startNewSession: vi.fn((startInput?: { config?: { sessionId?: string } }) => ({
				startResult: { sessionId: startInput?.config?.sessionId ?? "session-123" },
				sdkHost,
			})),
			endActiveSession: vi.fn().mockResolvedValue(undefined),
			fireAndForgetSend: vi.fn(),
			trackSessionStart: vi.fn((operation: () => Promise<unknown>) => operation()),
		},
		messages: {
			appendAndEmit: vi.fn(),
			emitSessionEvents: vi.fn(),
		},
		taskHistory: {
			findHistoryItem: vi.fn(() => (input.hasHistoryItem === false ? undefined : historyItem)),
			updateTaskHistory: vi.fn().mockResolvedValue([]),
			updateTaskHistoryItem: vi.fn().mockResolvedValue(undefined),
		},
		sessionConfigBuilder: {
			build: vi.fn().mockResolvedValue(config),
		},
		buildStartSessionInput: vi.fn((startConfig, startInput) => ({
			config: startConfig,
			interactive: true,
			prompt: startInput.prompt,
		})),
		createHistoryItemFromSession: vi.fn((sessionId, task, modelId, cwd) => ({
			id: sessionId,
			task,
			ts: 1,
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			modelId,
			cwdOnTaskInitialization: cwd,
		})),
		clearTask: vi.fn().mockResolvedValue(undefined),
		setTask: vi.fn((task) => {
			state.task = task as { taskId: string } | undefined
		}),
		onAskResponse: vi.fn().mockResolvedValue(undefined),
		onCancelTask: vi.fn().mockResolvedValue(undefined),
		getWorkspaceRoot: vi.fn().mockResolvedValue("/workspace"),
		createTempSessionHost: vi.fn().mockResolvedValue(tempHost),
		loadInitialMessages: vi.fn().mockResolvedValue([{ role: "user", content: "hello" }]),
		resolveContextMentions: vi.fn(async (text: string) => `resolved: ${text}`),
		isClineManagedProviderActive: vi.fn(() => false),
		emitClineAuthError: vi.fn(),
		onStartBlocked: vi.fn(),
		captureProviderApiError: vi.fn(),
		postStateToWebview: vi.fn().mockResolvedValue(undefined),
	} as unknown as SdkTaskStartCoordinatorOptions & {
		sessions: SdkTaskStartCoordinatorOptions["sessions"] & {
			startNewSession: ReturnType<typeof vi.fn>
			endActiveSession: ReturnType<typeof vi.fn>
			fireAndForgetSend: ReturnType<typeof vi.fn>
			trackSessionStart: ReturnType<typeof vi.fn>
		}
		messages: SdkTaskStartCoordinatorOptions["messages"] & {
			appendAndEmit: ReturnType<typeof vi.fn>
			emitSessionEvents: ReturnType<typeof vi.fn>
		}
		taskHistory: SdkTaskStartCoordinatorOptions["taskHistory"] & {
			findHistoryItem: ReturnType<typeof vi.fn>
			updateTaskHistory: ReturnType<typeof vi.fn>
			updateTaskHistoryItem: ReturnType<typeof vi.fn>
		}
		sessionConfigBuilder: SdkTaskStartCoordinatorOptions["sessionConfigBuilder"] & { build: ReturnType<typeof vi.fn> }
		buildStartSessionInput: ReturnType<typeof vi.fn>
		createHistoryItemFromSession: ReturnType<typeof vi.fn>
		clearTask: ReturnType<typeof vi.fn>
		createTempSessionHost: ReturnType<typeof vi.fn>
		loadInitialMessages: ReturnType<typeof vi.fn>
		resolveContextMentions: ReturnType<typeof vi.fn>
		isClineManagedProviderActive: ReturnType<typeof vi.fn>
		emitClineAuthError: ReturnType<typeof vi.fn>
		onStartBlocked: ReturnType<typeof vi.fn>
		captureProviderApiError: ReturnType<typeof vi.fn>
		postStateToWebview: ReturnType<typeof vi.fn>
	}

	return {
		coordinator: new SdkTaskStartCoordinator(options),
		options,
		state,
		tempHost,
	}
}

interface MakeCoordinatorInput {
	mode: "act" | "plan"
	config: {
		providerId: string
		modelId: string
		apiKey: string
	}
	historyItem: HistoryItem
	hasHistoryItem: boolean
}
