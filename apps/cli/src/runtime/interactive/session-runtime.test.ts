import {
	createSessionCompactionState,
	type ProviderSettingsManager,
	type SessionManifest,
	SessionNotFoundError,
	SessionSource,
	type ToolApprovalRequest,
	type ToolApprovalResult,
} from "@cline/core";
import type { AgentTool, Message } from "@cline/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatCommandState } from "../../utils/chat-commands";
import type { Config } from "../../utils/types";

const createCliCoreMock = vi.hoisted(() => vi.fn());
const compactInteractiveMessagesMock = vi.hoisted(() => vi.fn());
const createRuntimeHooksMock = vi.hoisted(() => vi.fn());
const setActiveCliSessionMock = vi.hoisted(() => vi.fn());
const loadInteractiveResumeMessagesMock = vi.hoisted(() => vi.fn());
const subscribeToAgentEventsMock = vi.hoisted(() => vi.fn());
const subscribeToPendingPromptEventsMock = vi.hoisted(() => vi.fn());
const markAbortInProgressMock = vi.hoisted(() => vi.fn());
const submitAndExitInTerminalMock = vi.hoisted(() => vi.fn());
const createInteractiveExitSummaryMock = vi.hoisted(() => vi.fn());
const featureFlags = vi.hoisted(() => ({
	value: {} as Record<string, unknown>,
}));

vi.mock("../../utils/feature-flags", () => ({
	CLINE_PROVIDER_STAGE_FLAG: "cli-cline-provider-stage",
	getCliFeatureFlagsService: () => ({
		getCacheSnapshot: () => ({
			flagsPayload: { featureFlags: featureFlags.value },
		}),
	}),
}));

vi.mock("../../session/session", () => ({
	createCliCore: createCliCoreMock,
}));

vi.mock("../../utils/approval", () => ({
	submitAndExitInTerminal: submitAndExitInTerminalMock,
}));

vi.mock("../../utils/hooks", () => ({
	createRuntimeHooks: createRuntimeHooksMock,
}));

vi.mock("../../utils/output", () => ({
	setActiveCliSession: setActiveCliSessionMock,
}));

vi.mock("../../utils/resume", () => ({
	loadInteractiveResumeMessages: loadInteractiveResumeMessagesMock,
}));

vi.mock("../active-runtime", () => ({
	markAbortInProgress: markAbortInProgressMock,
}));

vi.mock("../session-events", () => ({
	subscribeToAgentEvents: subscribeToAgentEventsMock,
	subscribeToPendingPromptEvents: subscribeToPendingPromptEventsMock,
}));

vi.mock("./compaction", () => ({
	compactInteractiveMessages: compactInteractiveMessagesMock,
}));

vi.mock("./exit-summary", () => ({
	createInteractiveExitSummary: createInteractiveExitSummaryMock,
}));

function createConfig(): Config {
	return {
		providerId: "anthropic",
		modelId: "claude-test",
		apiKey: "",
		cwd: "/tmp/project",
		workspaceRoot: "/tmp/project",
		systemPrompt: "system",
		mode: "act",
		enableTools: true,
		enableSpawnAgent: true,
		enableAgentTeams: true,
		verbose: false,
		thinking: false,
		outputMode: "text",
		sandbox: false,
		defaultToolAutoApprove: true,
		toolPolicies: {
			"*": { autoApprove: true },
		},
	};
}

function createChatCommandState(config = createConfig()): ChatCommandState {
	return {
		enableTools: config.enableTools,
		autoApproveTools: config.defaultToolAutoApprove,
		cwd: config.cwd,
		workspaceRoot: config.workspaceRoot?.trim() || config.cwd,
	};
}

function createProviderSettingsManager(): ProviderSettingsManager {
	return {
		getProviderSettings: vi.fn().mockReturnValue(undefined),
	} as unknown as ProviderSettingsManager;
}

function createManifest(sessionId: string): SessionManifest {
	return {
		version: 1,
		session_id: sessionId,
		source: SessionSource.CLI,
		pid: 1,
		started_at: "2026-01-01T00:00:00.000Z",
		status: "running",
		interactive: true,
		provider: "anthropic",
		model: "claude-test",
		cwd: "/tmp/project",
		workspace_root: "/tmp/project",
		enable_tools: true,
		enable_spawn: true,
		enable_teams: true,
	};
}

async function importRuntime() {
	return await import("./session-runtime");
}

function makeSwitchToActModeTool(): AgentTool {
	return {
		name: "switch_to_act_mode",
		description: "Switch to act mode",
		inputSchema: { type: "object", properties: {} },
		execute: () => ({ ok: true }),
	};
}

function makeManager() {
	let startCount = 0;
	const start = vi.fn(async (_input?: unknown) => {
		startCount += 1;
		const sessionId = `session-${startCount}`;
		return {
			sessionId,
			manifest: createManifest(sessionId),
			manifestPath: `/tmp/${sessionId}.json`,
			messagesPath: `/tmp/${sessionId}.messages.json`,
		};
	});
	return {
		start,
		pluginCommands: { list: vi.fn(), run: vi.fn() },
		stop: vi.fn(async () => {}),
		send: vi.fn(),
		getAccumulatedUsage: vi.fn(),
		abort: vi.fn(),
		dispose: vi.fn(),
		get: vi.fn(),
		readMessages: vi.fn(async (): Promise<Message[]> => []),
		readSessionCompactionState: vi.fn().mockResolvedValue(undefined),
		updateSessionCompactionState: vi.fn(),
		readTranscript: vi.fn(),
		ingestHookEvent: vi.fn(),
		subscribe: vi.fn(),
		updateSessionModel: vi.fn(),
		updateSessionConnection: vi.fn(async () => {}),
		pendingPrompts: {
			update: vi.fn(),
		},
		restore: vi.fn(),
	};
}

function makeTurnResult() {
	return {
		text: "ok",
		usage: { inputTokens: 0, outputTokens: 0 },
		messages: [],
		toolCalls: [],
		iterations: 1,
		finishReason: "completed" as const,
		model: { id: "claude-test", provider: "anthropic" },
		startedAt: new Date("2026-01-01T00:00:00.000Z"),
		endedAt: new Date("2026-01-01T00:00:00.100Z"),
		durationMs: 100,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error?: unknown) => void;
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

async function makeRuntime(
	manager: ReturnType<typeof makeManager>,
	options: {
		config?: Config;
		resumeSessionId?: string;
		resolveToolPolicy?: (toolName: string) => Config["toolPolicies"][string];
		requestToolApproval?: (
			request: ToolApprovalRequest,
		) => Promise<ToolApprovalResult>;
	} = {},
) {
	createCliCoreMock.mockResolvedValue(manager);
	const config = options.config ?? createConfig();
	const { createInteractiveSessionRuntime } = await importRuntime();
	return createInteractiveSessionRuntime({
		config,
		providerSettingsManager: createProviderSettingsManager(),
		resumeSessionId: options.resumeSessionId,
		chatCommandState: createChatCommandState(config),
		requestToolApproval:
			options.requestToolApproval ??
			(async (_request: ToolApprovalRequest): Promise<ToolApprovalResult> => ({
				approved: true,
			})),
		resolveToolPolicy:
			options.resolveToolPolicy ?? (() => ({ autoApprove: true })),
		askQuestionRef: { current: null },
		resolveMistakeLimitDecision: undefined,
		switchToActModeTool: makeSwitchToActModeTool(),
		onAgentEvent: vi.fn(),
		onTeamEvent: vi.fn(),
		onPendingPrompts: vi.fn(),
		onPendingPromptSubmitted: vi.fn(),
	});
}

describe("createInteractiveSessionRuntime", () => {
	beforeEach(() => {
		createCliCoreMock.mockReset();
		compactInteractiveMessagesMock.mockReset();
		createRuntimeHooksMock.mockReset();
		setActiveCliSessionMock.mockReset();
		loadInteractiveResumeMessagesMock.mockReset();
		subscribeToAgentEventsMock.mockReset();
		subscribeToPendingPromptEventsMock.mockReset();
		markAbortInProgressMock.mockReset();
		submitAndExitInTerminalMock.mockReset();
		createInteractiveExitSummaryMock.mockReset();
		featureFlags.value = {};
		createRuntimeHooksMock.mockReturnValue({
			hooks: undefined,
			shutdown: vi.fn().mockResolvedValue(undefined),
		});
		loadInteractiveResumeMessagesMock.mockResolvedValue([]);
		subscribeToAgentEventsMock.mockReturnValue(() => {});
		subscribeToPendingPromptEventsMock.mockReturnValue(() => {});
	});

	it.each([
		undefined,
		"resumed-session",
	])("shares initialization between plugin catalog discovery and session startup (%s)", async (resumeSessionId) => {
		const manager = makeManager();
		manager.get.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		const runtime = await makeRuntime(manager, { resumeSessionId });
		if (resumeSessionId)
			loadInteractiveResumeMessagesMock.mockResolvedValue([
				{ role: "user", content: "resume" },
			]);
		const gate = deferred<typeof manager>();
		createCliCoreMock.mockReturnValue(gate.promise);
		const commands = runtime.getPluginCommandsApi();
		const ready = runtime.ensureReady();
		expect(createCliCoreMock).toHaveBeenCalledTimes(1);
		gate.resolve(manager);
		expect(await commands).toBe(manager.pluginCommands);
		await ready;
		expect(manager.start).toHaveBeenCalledTimes(1);
		expect(subscribeToAgentEventsMock).toHaveBeenCalledTimes(1);
		await runtime.cleanup();
		expect(manager.dispose).toHaveBeenCalledTimes(1);
	});

	it("blocks a removed Cline provider before starting, then starts after a provider change", async () => {
		featureFlags.value = { "cli-cline-provider-stage": "removed" };
		const manager = makeManager();
		manager.get.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		const config = { ...createConfig(), providerId: "cline" };
		const runtime = await makeRuntime(manager, { config });
		const { ClineProviderRemovedError } = await import(
			"../../utils/cline-provider-stage"
		);

		await expect(runtime.ensureReady()).rejects.toBeInstanceOf(
			ClineProviderRemovedError,
		);
		expect(manager.start).not.toHaveBeenCalled();

		config.providerId = "anthropic";
		await runtime.ensureReady();
		expect(manager.start).toHaveBeenCalledTimes(1);
		await runtime.cleanup();
	});

	it("checks a removed Cline provider before tearing down the live session", async () => {
		const manager = makeManager();
		manager.get.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		const config = createConfig();
		const runtime = await makeRuntime(manager, { config });
		await runtime.ensureReady();
		featureFlags.value = { "cli-cline-provider-stage": "removed" };
		config.providerId = "cline-pass";
		manager.get.mockImplementation(async (id: string) =>
			id === "other" ? createManifest("other") : undefined,
		);
		loadInteractiveResumeMessagesMock.mockResolvedValue([
			{ role: "user", content: "resume" },
		]);

		await expect(runtime.restartWithMessages([])).rejects.toThrow(
			"Cline credits and ClinePass ended on",
		);
		await expect(runtime.resetForNewSession()).rejects.toThrow(
			"Cline credits and ClinePass ended on",
		);
		await expect(runtime.resumeSession("other")).rejects.toThrow(
			"Cline credits and ClinePass ended on",
		);
		expect(manager.stop).not.toHaveBeenCalled();
		expect(runtime.getActiveSessionId()).toBe("session-1");
		await runtime.cleanup();
	});

	it("keeps Cline usable in the warning stage", async () => {
		featureFlags.value = { "cli-cline-provider-stage": "warning" };
		const manager = makeManager();
		manager.get.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		const runtime = await makeRuntime(manager, {
			config: { ...createConfig(), providerId: "cline" },
		});
		await runtime.ensureReady();
		expect(manager.start).toHaveBeenCalledTimes(1);
		await runtime.cleanup();
	});

	it("retries failed shared initialization", async () => {
		const manager = makeManager();
		const runtime = await makeRuntime(manager);
		createCliCoreMock.mockRejectedValueOnce(new Error("startup failed"));
		await expect(runtime.getPluginCommandsApi()).rejects.toThrow(
			"startup failed",
		);
		expect(await runtime.getPluginCommandsApi()).toBe(manager.pluginCommands);
		expect(createCliCoreMock).toHaveBeenCalledTimes(2);
		await runtime.cleanup();
	});

	it("awaits and disposes plugin-only initialization during cleanup", async () => {
		const manager = makeManager();
		const runtime = await makeRuntime(manager);
		const gate = deferred<typeof manager>();
		createCliCoreMock.mockReturnValue(gate.promise);
		const commands = expect(runtime.getPluginCommandsApi()).rejects.toThrow(
			"shutdown requested",
		);
		const cleanup = runtime.cleanup();
		gate.resolve(manager);
		await commands;
		await cleanup;
		expect(manager.dispose).toHaveBeenCalledExactlyOnceWith(
			"cli_interactive_startup_cancelled",
		);
		await expect(runtime.getPluginCommandsApi()).rejects.toThrow(
			"shutdown requested",
		);
		expect(createCliCoreMock).toHaveBeenCalledTimes(1);
	});

	it("manual compact updates the active session sidecar without restarting", async () => {
		const sessionId = "sess-active";
		const messages = [
			{ id: "u1", role: "user" as const, content: "hello" },
			{ id: "a1", role: "assistant" as const, content: "world" },
		];
		const compactionState = createSessionCompactionState({
			sourceMessages: messages,
			compactedMessages: [
				{ id: "summary", role: "user" as const, content: "summary" },
			],
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const manager = {
			start: vi.fn().mockResolvedValue({
				sessionId,
				manifest: createManifest(sessionId),
				manifestPath: "/tmp/session.json",
				messagesPath: "/tmp/session.messages.json",
			}),
			readMessages: vi.fn().mockResolvedValue(messages),
			updateSessionCompactionState: vi
				.fn()
				.mockResolvedValue({ updated: true }),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn(),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		compactInteractiveMessagesMock.mockResolvedValue({
			compacted: true,
			canonicalMessages: messages,
			compactionState,
		});
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
		});

		await runtime.ensureReady();
		const result = await runtime.compactCurrentSession();

		expect(result).toEqual({
			messagesBefore: messages.length,
			messagesAfter: messages.length,
			workingContextMessagesAfter: compactionState.messages.length,
			compacted: true,
		});
		expect(manager.start).toHaveBeenCalledTimes(1);
		expect(manager.stop).not.toHaveBeenCalled();
		expect(manager.readMessages).toHaveBeenCalledWith(sessionId);
		expect(compactInteractiveMessagesMock).toHaveBeenCalledWith({
			config: expect.objectContaining({
				providerId: "anthropic",
				modelId: "claude-test",
			}),
			providerSettingsManager: expect.objectContaining({
				getProviderSettings: expect.any(Function),
			}),
			sessionId,
			messages,
			abortSignal: expect.any(AbortSignal),
		});
		expect(manager.updateSessionCompactionState).toHaveBeenCalledWith(
			sessionId,
			compactionState,
		);
		expect(runtime.getActiveSessionId()).toBe(sessionId);
	});

	it("rejects manual compact while the active session is running", async () => {
		const sessionId = "sess-running";
		const messages = [{ role: "user" as const, content: "hello" }];
		const manager = {
			start: vi.fn().mockResolvedValue({
				sessionId,
				manifest: createManifest(sessionId),
				manifestPath: "/tmp/session.json",
				messagesPath: "/tmp/session.messages.json",
			}),
			readMessages: vi.fn().mockResolvedValue(messages),
			updateSessionCompactionState: vi
				.fn()
				.mockResolvedValue({ updated: true }),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn().mockResolvedValue({
				sessionId,
				status: "running",
			}),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
		});

		await runtime.ensureReady();

		await expect(runtime.compactCurrentSession()).rejects.toThrow(
			"Cannot compact while the current turn is running",
		);
		expect(manager.readMessages).toHaveBeenCalledWith(sessionId);
		expect(compactInteractiveMessagesMock).not.toHaveBeenCalled();
		expect(manager.updateSessionCompactionState).not.toHaveBeenCalled();
	});

	it("rejects manual compact when compaction is disabled", async () => {
		const manager = makeManager();
		const config = createConfig();
		config.compaction = { enabled: false };
		const runtime = await makeRuntime(manager, { config });

		await runtime.ensureReady();

		await expect(runtime.compactCurrentSession()).rejects.toThrow(
			"compaction is off",
		);
		expect(compactInteractiveMessagesMock).not.toHaveBeenCalled();
		expect(manager.updateSessionCompactionState).not.toHaveBeenCalled();
	});

	it("carries compacted working context across mode-switch restarts", async () => {
		const firstSessionId = "sess-mode-before";
		const secondSessionId = "sess-mode-after";
		const prefixMessage = {
			id: "u1",
			role: "user" as const,
			content: "large original",
		};
		const tailMessage = {
			id: "u2",
			role: "user" as const,
			content: "new canonical tail",
		};
		const messages = [prefixMessage, tailMessage];
		const summaryMessage = {
			id: "summary",
			role: "user" as const,
			content: "summary",
		};
		const compactionState = createSessionCompactionState({
			sourceMessages: [prefixMessage],
			compactedMessages: [summaryMessage],
			conversationId: firstSessionId,
			systemPrompt: "compacted system",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const manager = {
			start: vi
				.fn()
				.mockResolvedValueOnce({
					sessionId: firstSessionId,
					manifest: createManifest(firstSessionId),
					manifestPath: "/tmp/session-before.json",
					messagesPath: "/tmp/session-before.messages.json",
				})
				.mockResolvedValueOnce({
					sessionId: secondSessionId,
					manifest: createManifest(secondSessionId),
					manifestPath: "/tmp/session-after.json",
					messagesPath: "/tmp/session-after.messages.json",
				}),
			readMessages: vi.fn().mockResolvedValue(messages),
			readSessionCompactionState: vi.fn().mockResolvedValue(compactionState),
			updateSessionCompactionState: vi
				.fn()
				.mockResolvedValue({ updated: true }),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn(),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
		});

		await runtime.ensureReady();
		await runtime.applyMode("plan");

		expect(manager.readMessages).toHaveBeenCalledWith(firstSessionId);
		expect(manager.readSessionCompactionState).toHaveBeenCalledWith(
			firstSessionId,
		);
		expect(manager.stop).toHaveBeenCalledWith(firstSessionId);
		const restartInput = manager.start.mock.calls[1]?.[0];
		expect(restartInput).toMatchObject({
			initialMessages: messages,
			initialCompactionState: expect.objectContaining({
				source_message_count: messages.length,
				messages: [summaryMessage, tailMessage],
				system_prompt: "compacted system",
			}),
		});
		expect(restartInput.initialCompactionState).not.toHaveProperty(
			"conversation_id",
		);
		expect(manager.updateSessionCompactionState).not.toHaveBeenCalled();
		expect(runtime.getActiveSessionId()).toBe(secondSessionId);
	});

	it("defers creating the replacement session after a new-session reset", async () => {
		let startCount = 0;
		const manager = {
			start: vi.fn().mockImplementation(async () => {
				startCount += 1;
				const sessionId = `session-${startCount}`;
				return {
					sessionId,
					manifest: createManifest(sessionId),
					manifestPath: `/tmp/${sessionId}.json`,
					messagesPath: `/tmp/${sessionId}.messages.json`,
				};
			}),
			readMessages: vi.fn().mockResolvedValue([]),
			readSessionCompactionState: vi.fn().mockResolvedValue(undefined),
			updateSessionCompactionState: vi.fn(),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn(),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		const onActiveSessionChange = vi.fn();
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
			onActiveSessionChange,
		});

		await runtime.ensureReady();
		expect(manager.start).toHaveBeenCalledOnce();
		expect(runtime.getActiveSessionId()).toBe("session-1");
		expect(onActiveSessionChange).toHaveBeenCalledTimes(1);

		await runtime.resetForNewSession();

		expect(manager.stop).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledOnce();
		expect(runtime.getActiveSessionId()).toBe("");
		expect(setActiveCliSessionMock).toHaveBeenLastCalledWith(undefined);
		expect(onActiveSessionChange).toHaveBeenCalledTimes(2);

		await runtime.ensureReady();

		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(runtime.getActiveSessionId()).toBe("session-2");
		expect(onActiveSessionChange).toHaveBeenCalledTimes(3);
	});

	it("holds concurrent ensureReady during a restart instead of booting an empty session", async () => {
		const manager = makeManager();
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		expect(runtime.getActiveSessionId()).toBe("session-1");

		// Keep the replacement session's start in flight so the restart window
		// (old session stopped, no active session yet) stays open.
		const gate = deferred<void>();
		manager.start.mockImplementationOnce(async () => {
			await gate.promise;
			return {
				sessionId: "session-restarted",
				manifest: createManifest("session-restarted"),
				manifestPath: "/tmp/session-restarted.json",
				messagesPath: "/tmp/session-restarted.messages.json",
			};
		});

		const restart = runtime.restartWithCurrentMessages();
		await vi.waitFor(() => {
			expect(manager.start).toHaveBeenCalledTimes(2);
		});

		// A message submitted mid-restart (e.g. right after a plan/act toggle)
		// calls ensureReady; it must wait for the restart instead of booting a
		// blank session that races the replacement for the active slot.
		const ready = runtime.ensureReady();
		gate.resolve();
		await Promise.all([restart, ready]);

		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(runtime.getActiveSessionId()).toBe("session-restarted");
	});

	it("adds a live interactive approval policy hook to started sessions", async () => {
		const manager = makeManager();
		const upstreamBeforeTool = vi.fn(async () => ({
			input: { text: "updated" },
		}));
		createRuntimeHooksMock.mockReturnValueOnce({
			hooks: {
				beforeTool: upstreamBeforeTool,
			},
			shutdown: vi.fn(async () => {}),
		});
		const runtime = await makeRuntime(manager, {
			resolveToolPolicy: (toolName) => ({
				autoApprove: toolName === "echo",
			}),
		});

		await runtime.ensureReady();

		const startInput = manager.start.mock.calls[0]?.[0] as
			| { config?: Config }
			| undefined;
		const beforeTool = startInput?.config?.hooks?.beforeTool;
		expect(beforeTool).toBeTypeOf("function");

		const result = await beforeTool?.({
			snapshot: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				status: "running",
				iteration: 1,
				messages: [],
				pendingToolCalls: [],
				usage: {
					inputTokens: 0,
					outputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				},
			},
			tool: {
				name: "echo",
				description: "",
				inputSchema: {},
				execute: async () => "ok",
			},
			toolCall: {
				type: "tool-call",
				toolCallId: "call-1",
				toolName: "echo",
				input: { text: "original" },
			},
			input: { text: "original" },
		});

		expect(upstreamBeforeTool).toHaveBeenCalledOnce();
		expect(result).toEqual({
			input: { text: "updated" },
			policy: { autoApprove: true },
		});
	});

	it("starts fresh after resetting an initially resumed session", async () => {
		let startCount = 0;
		const manager = {
			start: vi.fn().mockImplementation(async () => {
				startCount += 1;
				const sessionId = `session-${startCount}`;
				return {
					sessionId,
					manifest: createManifest(sessionId),
					manifestPath: `/tmp/${sessionId}.json`,
					messagesPath: `/tmp/${sessionId}.messages.json`,
				};
			}),
			readMessages: vi.fn().mockResolvedValue([]),
			readSessionCompactionState: vi.fn().mockResolvedValue(undefined),
			updateSessionCompactionState: vi.fn(),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn(),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			resumeSessionId: "resumed-session",
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
		});

		await runtime.ensureReady();

		expect(loadInteractiveResumeMessagesMock).toHaveBeenNthCalledWith(
			1,
			manager,
			"resumed-session",
		);
		expect(manager.start).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				config: expect.objectContaining({ sessionId: "resumed-session" }),
			}),
		);

		await runtime.resetForNewSession();
		await runtime.ensureReady();

		expect(loadInteractiveResumeMessagesMock).toHaveBeenNthCalledWith(
			2,
			manager,
			undefined,
		);
		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(manager.start).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				config: expect.not.objectContaining({
					sessionId: "resumed-session",
				}),
			}),
		);
	});

	it("keeps explicit empty restarts eager for config-driven restarts", async () => {
		let startCount = 0;
		const manager = {
			start: vi.fn().mockImplementation(async () => {
				startCount += 1;
				const sessionId = `session-${startCount}`;
				return {
					sessionId,
					manifest: createManifest(sessionId),
					manifestPath: `/tmp/${sessionId}.json`,
					messagesPath: `/tmp/${sessionId}.messages.json`,
				};
			}),
			readMessages: vi.fn().mockResolvedValue([]),
			readSessionCompactionState: vi.fn().mockResolvedValue(undefined),
			updateSessionCompactionState: vi.fn(),
			stop: vi.fn().mockResolvedValue(undefined),
			dispose: vi.fn().mockResolvedValue(undefined),
			ingestHookEvent: vi.fn().mockResolvedValue(undefined),
			get: vi.fn(),
			list: vi.fn(),
			delete: vi.fn(),
			send: vi.fn(),
			getAccumulatedUsage: vi.fn(),
		};
		createCliCoreMock.mockResolvedValue(manager);
		const { createInteractiveSessionRuntime } = await importRuntime();
		const runtime = createInteractiveSessionRuntime({
			config: createConfig(),
			providerSettingsManager: createProviderSettingsManager(),
			chatCommandState: createChatCommandState(),
			requestToolApproval: vi.fn(),
			resolveToolPolicy: () => ({ autoApprove: true }),
			askQuestionRef: { current: null },
			resolveMistakeLimitDecision: undefined,
			switchToActModeTool: {} as never,
			onAgentEvent: vi.fn(),
			onTeamEvent: vi.fn(),
			onPendingPrompts: vi.fn(),
			onPendingPromptSubmitted: vi.fn(),
		});

		await runtime.ensureReady();
		await runtime.restartEmpty();

		expect(manager.stop).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(runtime.getActiveSessionId()).toBe("session-2");
	});

	it("recovers and retries when the active interactive session disappeared", async () => {
		const manager = makeManager();
		const messages = [
			{
				role: "user" as const,
				content: [{ type: "text" as const, text: "hi" }],
			},
		];
		manager.readMessages.mockResolvedValue(messages);
		manager.send
			.mockRejectedValueOnce(new SessionNotFoundError("session-1"))
			.mockResolvedValueOnce(makeTurnResult());
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		const result = await runtime.sendCurrentTurn({
			prompt: "second hi",
			mode: "act",
		});

		expect(result?.finishReason).toBe("completed");
		expect(manager.readMessages).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(manager.start).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				initialMessages: messages,
			}),
		);
		expect(manager.send).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ sessionId: "session-1" }),
		);
		expect(manager.send).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ sessionId: "session-2" }),
		);
		expect(runtime.getActiveSessionId()).toBe("session-2");
	});

	it("preserves the session id and applies changed provider config when restarting with the current messages", async () => {
		const manager = makeManager();
		const config = {
			...createConfig(),
			providerId: "cline",
			modelId: "anthropic/claude-sonnet-4.6",
			apiKey: "cline-key",
		};
		const messages: Message[] = [
			{ role: "user", content: [{ type: "text", text: "hello" }] },
		];
		manager.readMessages.mockResolvedValue(messages);
		const runtime = await makeRuntime(manager, { config });

		await runtime.ensureReady();
		expect(manager.start).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				config: expect.objectContaining({
					providerId: "cline",
					modelId: "anthropic/claude-sonnet-4.6",
					apiKey: "cline-key",
				}),
			}),
		);
		config.providerId = "openai-compatible";
		config.modelId = "custom-model";
		config.apiKey = "new-key";
		await runtime.restartWithCurrentMessages();

		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(manager.start).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				config: expect.objectContaining({
					sessionId: "session-1",
					providerId: "openai-compatible",
					modelId: "custom-model",
					apiKey: "new-key",
				}),
				initialMessages: messages,
			}),
		);
	});

	it("updates the active session connection in place without restarting", async () => {
		const manager = makeManager();
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		await runtime.updateCurrentSessionConnection({
			providerId: "openai",
			modelId: "codex-test",
		});

		expect(manager.updateSessionConnection).toHaveBeenCalledWith("session-1", {
			providerId: "openai",
			modelId: "codex-test",
		});
		expect(manager.start).toHaveBeenCalledTimes(1);
		expect(runtime.getActiveSessionId()).toBe("session-1");
	});

	it("defers the model-change restart while a tool approval is pending and leaves the approval answerable", async () => {
		const manager = makeManager();
		let resolveApproval!: (result: ToolApprovalResult) => void;
		const approvalResult = new Promise<ToolApprovalResult>((resolve) => {
			resolveApproval = resolve;
		});
		// A stop/detach during the pending approval would cancel it, matching the
		// hub's session.detach handling.
		manager.stop.mockImplementation(async () => {
			resolveApproval({ approved: false, reason: "session_stop" });
		});
		manager.get.mockResolvedValue({ status: "pending" });
		const runtime = await makeRuntime(manager, {
			requestToolApproval: () => approvalResult,
		});

		await runtime.ensureReady();
		const coreInput = createCliCoreMock.mock.calls[0]?.[0] as
			| {
					capabilities?: {
						requestToolApproval?: (
							request: ToolApprovalRequest,
						) => Promise<ToolApprovalResult>;
					};
			  }
			| undefined;
		const pendingApproval = coreInput?.capabilities?.requestToolApproval?.({
			sessionId: "session-1",
			agentId: "agent-1",
			conversationId: "conversation-1",
			iteration: 1,
			toolCallId: "call-1",
			toolName: "write_file",
			input: { path: "a.txt" },
			policy: { autoApprove: false },
		});
		expect(pendingApproval).toBeDefined();

		let approvalSettled = false;
		void pendingApproval?.then(() => {
			approvalSettled = true;
		});
		await Promise.resolve();
		expect(approvalSettled).toBe(false);

		const result = await runtime.applyModelConnectionChange({
			providerId: "openai",
			modelId: "new-model",
		});

		expect(result).toEqual({ restartDeferred: true });
		expect(manager.updateSessionConnection).toHaveBeenCalledWith("session-1", {
			providerId: "openai",
			modelId: "new-model",
		});
		expect(manager.stop).not.toHaveBeenCalled();
		expect(manager.abort).not.toHaveBeenCalled();
		expect(manager.start).toHaveBeenCalledTimes(1);
		expect(approvalSettled).toBe(false);

		// The approval still reaches the UI and can be answered normally.
		resolveApproval({ approved: true });
		await expect(pendingApproval).resolves.toEqual({ approved: true });
	});

	it("flushes a deferred model-change restart once the turn is idle", async () => {
		const manager = makeManager();
		manager.get.mockResolvedValue({ status: "pending" });
		const config = createConfig();
		const runtime = await makeRuntime(manager, { config });

		await runtime.ensureReady();
		config.providerId = "openai";
		config.modelId = "new-model";
		await runtime.applyModelConnectionChange({
			providerId: "openai",
			modelId: "new-model",
		});
		expect(manager.start).toHaveBeenCalledTimes(1);
		expect(await runtime.flushPendingModelRestart()).toBe(false);
		expect(manager.start).toHaveBeenCalledTimes(1);

		manager.get.mockResolvedValue({ status: "idle" });
		expect(await runtime.flushPendingModelRestart()).toBe(true);
		expect(manager.stop).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(manager.start).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				config: expect.objectContaining({
					sessionId: "session-1",
					providerId: "openai",
					modelId: "new-model",
				}),
			}),
		);
	});

	it("keeps the immediate restart path when no turn is active", async () => {
		const manager = makeManager();
		manager.get.mockResolvedValue({ status: "idle" });
		const config = createConfig();
		const runtime = await makeRuntime(manager, { config });

		await runtime.ensureReady();
		config.providerId = "openai";
		config.modelId = "new-model";
		const result = await runtime.applyModelConnectionChange({
			providerId: "openai",
			modelId: "new-model",
		});

		expect(result).toEqual({ restartDeferred: false });
		expect(manager.updateSessionConnection).toHaveBeenCalledWith("session-1", {
			providerId: "openai",
			modelId: "new-model",
		});
		expect(manager.stop).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledTimes(2);
	});

	it("does not reuse the session id when restarting empty", async () => {
		const manager = makeManager();
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		await runtime.restartEmpty();

		expect(manager.start).toHaveBeenCalledTimes(2);
		const secondStart = manager.start.mock.calls[1]?.[0] as {
			config?: { sessionId?: string };
		};
		expect(secondStart?.config?.sessionId).toBeUndefined();
	});

	it("recovers empty read-driven restarts when the active interactive session disappeared", async () => {
		const manager = makeManager();
		manager.readMessages.mockRejectedValueOnce(
			new SessionNotFoundError("session-1"),
		);
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		await runtime.restartWithCurrentMessages();

		expect(manager.readMessages).toHaveBeenCalledWith("session-1");
		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(manager.start).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				initialMessages: [],
			}),
		);
		expect(runtime.getActiveSessionId()).toBe("session-2");
	});

	it("does not restart with stale messages when another operation changes the active session during a read", async () => {
		const manager = makeManager();
		let runtime!: Awaited<ReturnType<typeof makeRuntime>>;
		manager.readMessages.mockImplementationOnce(async () => {
			await runtime.restartEmpty();
			return [
				{
					role: "user" as const,
					content: [{ type: "text" as const, text: "stale" }],
				},
			];
		});
		runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		await runtime.restartWithCurrentMessages();

		expect(manager.start).toHaveBeenCalledTimes(2);
		expect(runtime.getActiveSessionId()).toBe("session-2");
	});

	it("waits for missing-session recovery before cleanup disposes the manager", async () => {
		const manager = makeManager();
		const recoveryRead = deferred<Message[]>();
		manager.readMessages
			.mockImplementationOnce(() => recoveryRead.promise)
			.mockResolvedValue([]);
		manager.get.mockResolvedValue(undefined);
		manager.getAccumulatedUsage.mockResolvedValue(undefined);
		manager.send.mockRejectedValueOnce(new SessionNotFoundError("session-1"));
		const runtime = await makeRuntime(manager);

		await runtime.ensureReady();
		const sendPromise = runtime
			.sendCurrentTurn({
				prompt: "second hi",
				mode: "act",
			})
			.catch((error) => error);
		await vi.waitFor(() => {
			expect(manager.readMessages).toHaveBeenCalledWith("session-1");
		});

		let cleanupSettled = false;
		const cleanupPromise = runtime.cleanup().finally(() => {
			cleanupSettled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(cleanupSettled).toBe(false);
		expect(manager.get).not.toHaveBeenCalled();
		expect(manager.dispose).not.toHaveBeenCalled();

		recoveryRead.resolve([]);
		await cleanupPromise;
		const sendError = await sendPromise;

		expect(sendError).toBeInstanceOf(SessionNotFoundError);
		expect(manager.dispose).toHaveBeenCalledWith("cli_interactive_shutdown");
	});
});
