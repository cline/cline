import type {
	AgentEvent,
	AgentToolContext,
	HubEventEnvelope,
} from "@cline/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version as corePackageVersion } from "../../../package.json";
import { createSessionCompactionState } from "../../session/models/session-compaction";
import { SessionSource } from "../../types/common";
import type { CoreSessionEvent } from "../../types/events";
import type { HubTransportContext } from "../server/handlers/context";
import { projectSessionEvent } from "../server/handlers/session-event-projector";

const commandMock = vi.hoisted(() => vi.fn());
const subscribeMock = vi.hoisted(() => vi.fn());
const closeMock = vi.hoisted(() => vi.fn());
const disposeMock = vi.hoisted(() => vi.fn());
const getClientIdMock = vi.hoisted(() => vi.fn(() => "client-1"));
const restartLocalHubIfIdleAfterStartupTimeoutMock = vi.hoisted(() => vi.fn());

vi.mock("../client", () => ({
	NodeHubClient: class {
		private readonly url: string;

		constructor(options: { url: string }) {
			this.url = options.url;
		}

		command = commandMock;
		subscribe = subscribeMock;
		close = closeMock;
		dispose = disposeMock;
		getClientId = getClientIdMock;
		getUrl = () => this.url;
	},
	isHubCommandTimeoutError: (
		error: unknown,
		command?: string,
	): error is Error & { command?: string; code?: string } =>
		!!error &&
		typeof error === "object" &&
		(error as { code?: unknown }).code === "hub_command_timeout" &&
		(command === undefined ||
			(error as { command?: unknown }).command === command),
	restartLocalHubIfIdleAfterStartupTimeout:
		restartLocalHubIfIdleAfterStartupTimeoutMock,
}));

function createConfig() {
	return {
		providerId: "cline",
		modelId: "anthropic/claude-haiku-4.5",
		cwd: "/tmp/project",
		workspaceRoot: "/tmp/project",
		systemPrompt: "system",
		mode: "act" as const,
		checkpoint: { enabled: true },
		enableTools: true,
		enableSpawnAgent: true,
		enableAgentTeams: true,
	};
}

function agentDoneEvents(events: unknown[]) {
	return events.filter(
		(
			event,
		): event is {
			type: "agent_event";
			payload: { event: { type: "done"; [key: string]: unknown } };
		} =>
			!!event &&
			typeof event === "object" &&
			(event as { type?: unknown }).type === "agent_event" &&
			(event as { payload?: { event?: { type?: unknown } } }).payload?.event
				?.type === "done",
	);
}

describe("HubRuntimeHost", () => {
	it("round-trips worker identity without consuming the parent's completion", async () => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					cwd: "/tmp/project",
					workspaceRoot: "/tmp/project",
				},
			},
		});
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		const events: CoreSessionEvent[] = [];
		host.subscribe((event) => events.push(event));
		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
		});
		const ctx = {
			buildEvent: (event, payload, sessionId) => ({
				version: "v1",
				event,
				payload,
				sessionId,
			}),
			publish: (event: HubEventEnvelope) =>
				onEvent?.(JSON.parse(JSON.stringify(event))),
		} as HubTransportContext;
		const workerEvents: AgentEvent[] = [
			{ type: "iteration_start", iteration: 1 },
			{
				type: "content_start",
				contentType: "text",
				text: "Worker observation",
			},
			{ type: "content_end", contentType: "text", text: "Worker observation" },
			{
				type: "content_start",
				contentType: "reasoning",
				reasoning: "Checking UI",
			},
			{
				type: "content_end",
				contentType: "reasoning",
				reasoning: "Checked UI",
			},
			{
				type: "content_start",
				contentType: "tool",
				toolName: "read_files",
				toolCallId: "capture",
				input: {},
			},
			{
				type: "content_update",
				contentType: "tool",
				toolName: "read_files",
				toolCallId: "capture",
				update: { progress: "reading" },
			},
			{
				type: "content_end",
				contentType: "tool",
				toolName: "read_files",
				toolCallId: "capture",
				output: "captured",
			},
			{
				type: "done",
				reason: "completed",
				text: "Worker complete",
				iterations: 1,
			},
		];
		for (const event of workerEvents)
			await projectSessionEvent(ctx, {
				type: "agent_event",
				payload: {
					sessionId: "sess-1",
					event: {
						...event,
						agentId: "worker",
						conversationId: "worker-conversation",
						parentAgentId: "lead",
					},
				},
			});
		for (const hookEventName of ["tool_call", "tool_result"] as const)
			await projectSessionEvent(ctx, {
				type: "hook",
				payload: {
					sessionId: "sess-1",
					hookEventName,
					agentId: "worker",
					conversationId: "worker-conversation",
					parentAgentId: "lead",
					toolName: "read_files",
				},
			});
		const workerFrames = events.filter((event) => event.type === "agent_event");
		expect(workerFrames).toHaveLength(workerEvents.length + 2);
		for (const frame of workerFrames)
			if (frame.type === "agent_event")
				expect(frame.payload.event).toMatchObject({
					agentId: "worker",
					conversationId: "worker-conversation",
					parentAgentId: "lead",
				});
		const parentEvents: AgentEvent[] = [
			{
				type: "content_start",
				contentType: "text",
				text: "Combining findings",
			},
			{
				type: "done",
				reason: "completed",
				text: "Parent complete",
				iterations: 2,
			},
		];
		for (const event of parentEvents)
			await projectSessionEvent(ctx, {
				type: "agent_event",
				payload: {
					sessionId: "sess-1",
					event: {
						...event,
						agentId: "lead",
						conversationId: "parent-conversation",
						parentAgentId: null,
					},
				},
			});
		onEvent?.({
			version: "v1",
			event: "run.completed",
			sessionId: "sess-1",
			payload: { reason: "completed" },
		});
		expect(agentDoneEvents(events).map((event) => event.payload.event)).toEqual(
			[
				expect.objectContaining({
					text: "Worker complete",
					parentAgentId: "lead",
				}),
				expect.objectContaining({
					text: "Parent complete",
					parentAgentId: null,
				}),
			],
		);
		expect(events.filter((event) => event.type === "ended")).toHaveLength(1);
	});

	afterEach(() => {
		commandMock.mockReset();
		subscribeMock.mockReset();
		closeMock.mockReset();
		disposeMock.mockReset();
		getClientIdMock.mockClear();
		restartLocalHubIfIdleAfterStartupTimeoutMock.mockReset();
	});

	it("does not auto-start a run during session creation", async () => {
		subscribeMock.mockReturnValue(() => {});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		const started = await host.startSession({
			config: {
				...createConfig(),
				agentPluginPaths: ["./portable-plugin"],
			},
			source: SessionSource.CLI,
			localRuntime: {
				extensionContext: {
					client: {
						name: "cline-cli",
						version: "3.0.38",
						platform: "cli",
						platformVersion: "3.0.38",
						isMultiRoot: false,
					},
					user: {
						distinctId: "account-1",
						accountId: "account-1",
						organizationId: "org-1",
					},
				},
			},
			prompt: "Hey",
		});

		expect(started.sessionId).toBe("sess-1");
		expect(started.result).toBeUndefined();
		expect(commandMock).toHaveBeenCalledTimes(1);
		expect(subscribeMock).toHaveBeenCalledWith(expect.any(Function), {
			sessionId: "sess-1",
		});
		expect(commandMock).toHaveBeenCalledWith("session.create", {
			workspaceRoot: "/tmp/project",
			cwd: "/tmp/project",
			sessionConfig: expect.objectContaining({
				providerId: "cline",
				modelId: "anthropic/claude-haiku-4.5",
				cwd: "/tmp/project",
				workspaceRoot: "/tmp/project",
				systemPrompt: "system",
				mode: "act",
				checkpoint: { enabled: true },
				agentPluginPaths: ["./portable-plugin"],
				enableTools: true,
				enableSpawnAgent: true,
				enableAgentTeams: true,
				headers: expect.objectContaining({
					"HTTP-Referer": "https://cline.bot",
					"X-Title": "Cline",
					"User-Agent": "Cline/3.0.38",
					"X-IS-MULTIROOT": "false",
					"X-CLIENT-TYPE": "cline-cli",
					"X-CLIENT-VERSION": "3.0.38",
					"X-PLATFORM": "cli",
					"X-PLATFORM-VERSION": "3.0.38",
					"X-CORE-VERSION": corePackageVersion,
					"X-Task-ID": expect.any(String),
				}),
			}),
			metadata: expect.objectContaining({
				source: SessionSource.CLI,
				prompt: "Hey",
				interactive: false,
				sessionHistoryOrigin: {
					mode: "user",
					version: "3.0.38",
				},
			}),
			runtimeOptions: {
				clientContext: {
					name: "cline-cli",
					version: "3.0.38",
					platform: "cli",
					platformVersion: "3.0.38",
					isMultiRoot: false,
				},
				userContext: {
					distinctId: "account-1",
					accountId: "account-1",
					organizationId: "org-1",
				},
			},
			toolPolicies: undefined,
			initialMessages: undefined,
		});
	});

	it.each([
		{
			name: "a mixed case User-Agent",
			stored: { "uSeR-aGeNt": "LocalProxy/1.0", "x-trace": "fixture" },
			sent: { "uSeR-aGeNt": "LocalProxy/1.0", "x-trace": "fixture" },
		},
		{
			name: "no User-Agent",
			stored: { "x-trace": "fixture" },
			sent: { "User-Agent": "Cline/3.0.76", "x-trace": "fixture" },
		},
		{
			name: "no headers",
			stored: undefined,
			sent: { "User-Agent": "Cline/3.0.76" },
		},
	])("keeps stored provider headers with $name through the hub", async ({
		stored,
		sent,
	}) => {
		subscribeMock.mockReturnValue(() => {});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-headers",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const { prepareLocalRuntimeBootstrap } = await import(
			"../../services/local-runtime-bootstrap"
		);
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.startSession({
			config: {
				...createConfig(),
				providerId: "openai-compatible",
				modelId: "local-model",
			},
			localRuntime: {
				extensionContext: { client: { name: "cline-cli", version: "3.0.76" } },
			},
		});
		const { sessionConfig } = commandMock.mock.calls[0][1];
		const bootstrap = await prepareLocalRuntimeBootstrap({
			input: { config: sessionConfig },
			localRuntime: {
				extensionContext: { client: { name: "cline-cli", version: "3.0.76" } },
			},
			sessionId: "sess-headers",
			providerSettingsManager: {
				getProviderSettings: () => ({
					provider: "openai-compatible",
					model: "local-model",
					headers: stored,
				}),
			} as never,
			defaultTelemetry: undefined,
			defaultToolPolicies: undefined,
			onPluginEvent: () => {},
			onTeamEvent: () => {},
			createSpawnTool: () => ({
				name: "spawn",
				description: "",
				inputSchema: {},
				execute: vi.fn(),
			}),
			readSessionMetadata: async () => undefined,
			writeSessionMetadata: async () => {},
		});

		expect(sessionConfig.headers).toBeUndefined();
		expect(bootstrap.providerConfig.headers).toEqual(sent);
	});

	it("reconstructs tool content updates from hub events", async () => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		const events: unknown[] = [];
		host.subscribe((event) => events.push(event));
		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
		});

		onEvent?.({
			version: "v1",
			event: "tool.updated",
			sessionId: "sess-1",
			payload: {
				toolCallId: "call-1",
				toolName: "run_commands",
				update: { stream: "stdout", chunk: "live output\n" },
			},
		});

		expect(events).toContainEqual({
			type: "agent_event",
			payload: {
				sessionId: "sess-1",
				event: {
					type: "content_update",
					contentType: "tool",
					toolCallId: "call-1",
					toolName: "run_commands",
					update: { stream: "stdout", chunk: "live output\n" },
				},
			},
		});
	});

	it("uses the hub-resolved workspace in the manifest for a pathless start", async () => {
		subscribeMock.mockReturnValue(() => {});
		const resolvedWorkspace = "/home/host/.cline/data/workspaces/chat";
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-pathless",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: resolvedWorkspace,
				},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		const started = await host.startSession({
			config: {
				...createConfig(),
				sessionId: "sess-pathless",
				cwd: undefined,
				workspaceRoot: undefined,
			},
			source: SessionSource.CORE,
		});

		expect(started.manifest.cwd).toBe(resolvedWorkspace);
		expect(started.manifest.workspace_root).toBe(resolvedWorkspace);
		const createPayload = commandMock.mock.calls[0]?.[1] as
			| Record<string, unknown>
			| undefined;
		expect(createPayload?.cwd).toBeUndefined();
		expect(createPayload?.workspaceRoot).toBeUndefined();
		expect(createPayload?.sessionConfig).toMatchObject({
			sessionId: "sess-pathless",
		});
		expect(createPayload?.sessionConfig).not.toHaveProperty("cwd");
		expect(createPayload?.sessionConfig).not.toHaveProperty("workspaceRoot");
	});

	it("rejects a pathless reply without the execution host workspace", async () => {
		const unsubscribe = vi.fn();
		subscribeMock.mockReturnValue(unsubscribe);
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-missing-workspace",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
				},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.startSession({
				config: {
					...createConfig(),
					sessionId: "sess-missing-workspace",
					cwd: undefined,
					workspaceRoot: undefined,
				},
				source: SessionSource.CORE,
			}),
		).rejects.toThrow("Hub runtime did not return a resolved workspace path.");
		expect(unsubscribe).toHaveBeenCalledTimes(1);
	});

	it("cleans a restored session when its host workspace is missing", async () => {
		const unsubscribe = vi.fn();
		subscribeMock.mockReturnValue(unsubscribe);
		commandMock.mockResolvedValue({
			ok: true,
			payload: {
				session: {
					sessionId: "sess-restored-missing-workspace",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
				},
				checkpoint: {},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.restoreSession({
				sessionId: "source-session",
				checkpointRunCount: 1,
				start: {
					config: {
						...createConfig(),
						sessionId: "sess-restored-missing-workspace",
						cwd: undefined,
						workspaceRoot: undefined,
					},
					source: SessionSource.CORE,
				},
			}),
		).rejects.toThrow("Hub runtime did not return a resolved workspace path.");
		expect(unsubscribe).toHaveBeenCalledTimes(1);
	});

	it("restarts an idle local hub and retries session.create after startup timeout", async () => {
		subscribeMock.mockReturnValue(() => {});
		const timeoutError = Object.assign(new Error("session.create timed out"), {
			command: "session.create",
			code: "hub_command_timeout",
		});
		commandMock.mockRejectedValueOnce(timeoutError).mockResolvedValueOnce({
			ok: true,
			payload: {
				session: {
					sessionId: "sess-recovered",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		restartLocalHubIfIdleAfterStartupTimeoutMock.mockResolvedValue(
			"ws://127.0.0.1:25464/hub",
		);

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost(
			{ url: "ws://127.0.0.1:25463/hub" },
			{ workspaceRoot: "/tmp/project", cwd: "/tmp/project" },
		);

		const started = await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		expect(started.sessionId).toBe("sess-recovered");
		expect(commandMock).toHaveBeenCalledTimes(2);
		expect(restartLocalHubIfIdleAfterStartupTimeoutMock).toHaveBeenCalledWith({
			url: "ws://127.0.0.1:25463/hub",
			workspaceRoot: "/tmp/project",
			cwd: "/tmp/project",
		});
		expect(disposeMock).toHaveBeenCalledOnce();
	});

	it("starts runs only through send", async () => {
		subscribeMock.mockReturnValue(() => {});
		const result = {
			text: "Hey!",
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalCost: 0,
			},
			messages: [],
			toolCalls: [],
			iterations: 1,
			finishReason: "completed",
			model: {
				id: "anthropic/claude-haiku-4.5",
				provider: "cline",
				info: {},
			},
			startedAt: new Date("2026-04-21T00:00:00.000Z"),
			endedAt: new Date("2026-04-21T00:00:01.000Z"),
			durationMs: 1000,
		};
		commandMock.mockResolvedValue({ ok: true, payload: { result } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		const sent = await host.runTurn({
			sessionId: "sess-1",
			prompt: "Hey",
			mode: "plan",
			delivery: "queue",
		});

		expect(subscribeMock).toHaveBeenCalledWith(expect.any(Function), {
			sessionId: "sess-1",
		});
		expect(commandMock).toHaveBeenCalledWith(
			"run.start",
			{
				sessionId: "sess-1",
				input: "Hey",
				mode: "plan",
				attachments: undefined,
				delivery: "queue",
			},
			"sess-1",
			{ timeoutMs: null },
		);
		expect(sent).toEqual(result);
	});

	it("projects canonical hub snapshots from replies and lifecycle events", async () => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		const snapshot = {
			version: 1,
			sessionId: "sess-snapshot",
			source: SessionSource.CLI,
			status: "running",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			endedAt: null,
			exitCode: null,
			interactive: true,
			workspace: { cwd: "/tmp/project", root: "/tmp/project" },
			model: {
				providerId: "cline",
				modelId: "anthropic/claude-haiku-4.5",
			},
			capabilities: {
				enableTools: true,
				enableSpawn: true,
				enableTeams: true,
			},
			lineage: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				isSubagent: false,
			},
			prompt: "Hey",
			messages: [{ role: "user", content: "Hey" }],
			usage: {
				inputTokens: 1,
				outputTokens: 2,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalCost: 0.01,
			},
		};
		commandMock.mockResolvedValueOnce({ ok: true, payload: { snapshot } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		const events: unknown[] = [];
		host.subscribe((event) => events.push(event));

		const started = await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
			interactive: true,
		});

		expect(started.sessionId).toBe("sess-snapshot");
		expect(started.manifest).toMatchObject({
			session_id: "sess-snapshot",
			provider: "cline",
			model: "anthropic/claude-haiku-4.5",
			interactive: true,
			prompt: "Hey",
		});

		onEvent?.({
			version: "v1",
			event: "session.updated",
			sessionId: "sess-snapshot",
			payload: {
				snapshot: { ...snapshot, status: "completed", exitCode: 0 },
			},
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "session_snapshot",
					payload: expect.objectContaining({
						sessionId: "sess-snapshot",
						snapshot: expect.objectContaining({
							version: 1,
							sessionId: "sess-snapshot",
							status: "completed",
							workspace: { cwd: "/tmp/project", root: "/tmp/project" },
						}),
					}),
				}),
			]),
		);
		// A snapshot-only session.updated reports the snapshot's status; it
		// must not fabricate "running" for a session whose turn has finished.
		const statusEvents = events.filter(
			(event): event is { type: "status"; payload: { status: string } } =>
				(event as { type?: unknown }).type === "status",
		);
		expect(statusEvents.at(-1)?.payload).toMatchObject({
			status: "completed",
		});

		// A session.updated with neither session nor snapshot reports nothing.
		onEvent?.({
			version: "v1",
			event: "session.updated",
			sessionId: "sess-snapshot",
			payload: {},
		});
		expect(
			events.filter((event) => (event as { type?: unknown }).type === "status")
				.length,
		).toBe(statusEvents.length);

		commandMock.mockResolvedValueOnce({ ok: true, payload: { snapshot } });
		await expect(host.getSession("sess-snapshot")).resolves.toMatchObject({
			sessionId: "sess-snapshot",
			provider: "cline",
			model: "anthropic/claude-haiku-4.5",
			agentId: "agent-1",
			conversationId: "conversation-1",
		});
	});

	it("bridges hub approval requests through runtime capabilities", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: string;
					sessionId: string;
					payload: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock
			.mockResolvedValueOnce({
				payload: {
					session: {
						sessionId: "sess-1",
						status: "running",
						createdAt: Date.now(),
						updatedAt: Date.now(),
						workspaceRoot: "/tmp/project",
						cwd: "/tmp/project",
					},
				},
			})
			.mockResolvedValueOnce({ ok: true, payload: {} });
		const eventOrder: string[] = [];
		const requestToolApproval = vi.fn(async () => {
			eventOrder.push("approval-requested");
			return {
				approved: true,
				reason: "ok",
			};
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({
			url: "ws://127.0.0.1:25463/hub",
			capabilities: { requestToolApproval },
		});
		host.subscribe((event) => {
			if (
				event.type === "agent_event" &&
				event.payload.event.type === "content_start" &&
				event.payload.event.contentType === "tool"
			) {
				eventOrder.push("tool-started");
			}
		});

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});
		onEvent?.({
			version: 1,
			event: "approval.requested",
			sessionId: "sess-1",
			payload: {
				approvalId: "approval-1",
				agentId: "agent-1",
				conversationId: "conversation-1",
				iteration: 2,
				toolCallId: "call-1",
				toolName: "run_commands",
				inputJson: '{"commands":["echo hi"]}',
				policy: { autoApprove: false },
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(eventOrder).toEqual(["tool-started", "approval-requested"]);
		expect(requestToolApproval).toHaveBeenCalledWith({
			sessionId: "sess-1",
			agentId: "agent-1",
			conversationId: "conversation-1",
			iteration: 2,
			toolCallId: "call-1",
			toolName: "run_commands",
			input: { commands: ["echo hi"] },
			policy: { autoApprove: false },
		});
		expect(commandMock).toHaveBeenLastCalledWith(
			"approval.respond",
			{ approvalId: "approval-1", approved: true, reason: "ok" },
			"sess-1",
		);

		onEvent?.({
			version: 1,
			event: "tool.started",
			sessionId: "sess-1",
			payload: {
				toolCallId: "call-1",
				toolName: "run_commands",
				input: { commands: ["echo hi"] },
			},
		});
		expect(eventOrder).toEqual(["tool-started", "approval-requested"]);
	});

	it.each([
		true,
		false,
	])("retains app capabilities after failed deletion and cleans up on retry (deleted=%s)", async (deleted) => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock
			.mockResolvedValueOnce({
				payload: {
					session: {
						sessionId: "sess-1",
						status: "running",
						createdAt: Date.now(),
						updatedAt: Date.now(),
						workspaceRoot: "/tmp/project",
						cwd: "/tmp/project",
					},
				},
			})
			.mockResolvedValue({ ok: true, payload: {} });
		const askQuestion = vi.fn(
			async (
				_question: string,
				_options: string[],
				_context: AgentToolContext,
			) => "Use the SDK",
		);
		const requestToolApproval = vi.fn(async () => ({
			approved: true,
			reason: "approved by app handler",
		}));
		const appCapabilities = {
			toolExecutors: { askQuestion },
			requestToolApproval,
		};

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			capabilities: appCapabilities,
			localRuntime: {
				extraTools: [
					{
						name: "custom_tool",
						description: "Custom tool",
						inputSchema: { type: "object" },
						successContext: "Keep going.",
						policyDependencies: ["delegate_tool"],
						executionMode: "sequential",
						execute: async () => "done",
					},
				],
			},
		});
		expect(commandMock.mock.calls[0]?.[0]).toBe("session.create");
		expect(commandMock.mock.calls[0]?.[1]).toMatchObject({
			runtimeOptions: {
				clientContributions: [
					{
						kind: "toolExecutor",
						executor: "askQuestion",
						capabilityName: "tool_executor.askQuestion",
					},
					{
						kind: "tool",
						name: "custom_tool",
						successContext: "Keep going.",
						policyDependencies: ["delegate_tool"],
						executionMode: "sequential",
					},
				],
			},
		});

		commandMock.mockRejectedValueOnce(new Error("delete failed"));
		await expect(host.deleteSession("sess-1")).rejects.toThrow("delete failed");
		expect(host.hasSessionSubscription("sess-1")).toBe(true);

		onEvent?.({
			version: "v1",
			event: "run.completed",
			sessionId: "sess-1",
			payload: { reason: "completed" },
		});
		onEvent?.({
			version: "v1",
			event: "capability.requested",
			sessionId: "sess-1",
			payload: {
				requestId: "capreq-1",
				targetClientId: "client-1",
				capabilityName: "tool_executor.askQuestion",
				payload: {
					args: ["Which approach?", ["Use the SDK", "Write custom code"]],
					context: {
						sessionId: "sess-1",
						agentId: "agent-1",
						conversationId: "conversation-1",
						iteration: 1,
					},
				},
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(askQuestion).toHaveBeenCalledWith(
			"Which approach?",
			["Use the SDK", "Write custom code"],
			expect.objectContaining({
				sessionId: "sess-1",
				agentId: "agent-1",
				conversationId: "conversation-1",
				iteration: 1,
			}),
		);
		expect(commandMock).toHaveBeenLastCalledWith(
			"capability.respond",
			{
				requestId: "capreq-1",
				ok: true,
				payload: { result: "Use the SDK" },
			},
			"sess-1",
		);

		onEvent?.({
			version: "v1",
			event: "approval.requested",
			sessionId: "sess-1",
			payload: {
				approvalId: "approval-1",
				agentId: "agent-1",
				conversationId: "conversation-1",
				iteration: 2,
				toolCallId: "call-approval-1",
				toolName: "run_commands",
				inputJson: '{"commands":["echo hi"]}',
				policy: { autoApprove: false },
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(requestToolApproval).toHaveBeenCalledWith({
			sessionId: "sess-1",
			agentId: "agent-1",
			conversationId: "conversation-1",
			iteration: 2,
			toolCallId: "call-approval-1",
			toolName: "run_commands",
			input: { commands: ["echo hi"] },
			policy: { autoApprove: false },
		});
		expect(commandMock).toHaveBeenLastCalledWith(
			"approval.respond",
			{
				approvalId: "approval-1",
				approved: true,
				reason: "approved by app handler",
			},
			"sess-1",
		);
		commandMock.mockResolvedValueOnce({ ok: true, payload: { deleted } });
		await expect(host.deleteSession("sess-1")).resolves.toBe(deleted);
		expect(commandMock).toHaveBeenLastCalledWith("session.delete", {
			sessionId: "sess-1",
		});
		expect(host.hasSessionSubscription("sess-1")).toBe(false);
		await host.dispose();
	});

	it("passes cancellation into long-running hub capability handlers", async () => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValueOnce({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		let receivedSignal: AbortSignal | undefined;
		let resolveExecutor: ((value: string) => void) | undefined;
		const askQuestion = vi.fn(
			async (
				_question: string,
				_options: string[],
				context: AgentToolContext,
			) => {
				receivedSignal = context.signal;
				return await new Promise<string>((resolve) => {
					resolveExecutor = resolve;
				});
			},
		);

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			capabilities: { toolExecutors: { askQuestion } },
		});

		onEvent?.({
			version: "v1",
			event: "capability.requested",
			sessionId: "sess-1",
			payload: {
				requestId: "capreq-1",
				targetClientId: "client-1",
				capabilityName: "tool_executor.askQuestion",
				payload: {
					args: ["Which approach?", ["Use the SDK"]],
					context: {
						agentId: "agent-1",
						conversationId: "conversation-1",
						iteration: 1,
					},
				},
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(receivedSignal).toBeDefined();
		expect(receivedSignal?.aborted).toBe(false);
		onEvent?.({
			version: "v1",
			event: "capability.resolved",
			sessionId: "sess-1",
			payload: {
				requestId: "capreq-1",
				capabilityName: "tool_executor.askQuestion",
				targetClientId: "client-1",
				ok: false,
				cancelled: true,
				error: "user cancelled",
			},
		});

		expect(receivedSignal?.aborted).toBe(true);
		resolveExecutor?.("Use the SDK");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(commandMock).not.toHaveBeenLastCalledWith(
			"capability.respond",
			expect.anything(),
			"sess-1",
		);
	});

	it("tears down session stream subscriptions when a session stops", async () => {
		const unsubscribe = vi.fn();
		subscribeMock.mockReturnValue(unsubscribe);
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.startSession({
			config: { ...createConfig(), sessionId: "sess-1" },
			source: SessionSource.CLI,
			prompt: "Hey",
		});
		expect(host.hasSessionSubscription("sess-1")).toBe(true);

		commandMock.mockResolvedValue({ ok: true, payload: {} });
		await host.stopSession("sess-1");

		expect(host.hasSessionSubscription("sess-1")).toBe(false);
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(commandMock).toHaveBeenLastCalledWith(
			"session.detach",
			{ sessionId: "sess-1" },
			"sess-1",
		);
	});

	it("maps hub completion events back to agent and lifecycle events without duplicating done", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event:
						| "assistant.finished"
						| "assistant.media"
						| "reasoning.finished"
						| "agent.done"
						| "run.completed";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "assistant.finished",
			sessionId: "sess-1",
			payload: { text: "hello" },
		});
		onEvent?.({
			version: 1,
			event: "assistant.media",
			sessionId: "sess-1",
			payload: {
				media: {
					id: "generated-1",
					modality: "image",
					mediaType: "image/png",
					source: { type: "base64", data: "aGVsbG8=" },
				},
			},
		});
		onEvent?.({
			version: 1,
			event: "reasoning.finished",
			sessionId: "sess-1",
			payload: { reasoning: "thought" },
		});
		onEvent?.({
			version: 1,
			event: "agent.done",
			sessionId: "sess-1",
			payload: {
				reason: "completed",
				text: "hello",
				iterations: 1,
				usage: { inputTokens: 2, outputTokens: 3, totalCost: 0.01 },
			},
		});
		onEvent?.({
			version: 1,
			event: "run.completed",
			sessionId: "sess-1",
			payload: { reason: "completed" },
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: { type: "content_end", contentType: "text", text: "hello" },
					}),
				}),
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: {
							type: "content_end",
							contentType: "media",
							media: {
								id: "generated-1",
								modality: "image",
								mediaType: "image/png",
								source: { type: "base64", data: "aGVsbG8=" },
							},
						},
					}),
				}),
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: {
							type: "content_end",
							contentType: "reasoning",
							reasoning: "thought",
						},
					}),
				}),
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: expect.objectContaining({
							type: "done",
							reason: "completed",
							text: "hello",
							iterations: 1,
						}),
					}),
				}),
			]),
		);
		expect(agentDoneEvents(events)).toHaveLength(1);
		expect(agentDoneEvents(events)[0]?.payload.event).toMatchObject({
			type: "done",
			reason: "completed",
			text: "hello",
			iterations: 1,
		});
		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "ended",
					payload: expect.objectContaining({
						sessionId: "sess-1",
						reason: "completed",
					}),
				}),
			]),
		);
	});

	it.each([
		undefined,
		0,
		4,
	])("round-trips projected usage with reasoning=%s and agent identity", async (reasoningTokenCount) => {
		let onEvent: ((event: HubEventEnvelope) => void) | undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		const ctx = {
			sessionHost: {
				getAccumulatedUsage: vi.fn().mockResolvedValue(undefined),
			},
			buildEvent: vi.fn<HubTransportContext["buildEvent"]>(
				(event, payload, sessionId) => ({
					version: "v1",
					event,
					payload,
					sessionId,
				}),
			),
			publish: (event: HubEventEnvelope) => {
				// Exercise the wire representation, including omitted optional fields.
				onEvent?.(JSON.parse(JSON.stringify(event)));
			},
		} as unknown as HubTransportContext;
		await projectSessionEvent(ctx, {
			type: "agent_event",
			payload: {
				sessionId: "sess-1",
				teamAgentId: "investigator",
				teamRole: "teammate",
				event: {
					type: "usage",
					agentId: "agent-teammate-1",
					conversationId: "conv-teammate-1",
					parentAgentId: "lead",
					inputTokens: 7,
					outputTokens: 5,
					cacheReadTokens: 2,
					cacheWriteTokens: 1,
					cost: 0.12,
					reasoningTokenCount,
					totalInputTokens: 17,
					totalOutputTokens: 8,
					totalCacheReadTokens: 3,
					totalCacheWriteTokens: 3,
					totalCost: 0.23,
				},
			},
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: {
						sessionId: "sess-1",
						teamAgentId: "investigator",
						teamRole: "teammate",
						event: {
							type: "usage",
							agentId: "agent-teammate-1",
							conversationId: "conv-teammate-1",
							parentAgentId: "lead",
							inputTokens: 7,
							outputTokens: 5,
							cacheReadTokens: 2,
							cacheWriteTokens: 1,
							cost: 0.12,
							reasoningTokenCount,
							totalInputTokens: 17,
							totalOutputTokens: 8,
							totalCacheReadTokens: 3,
							totalCacheWriteTokens: 3,
							totalCost: 0.23,
						},
					},
				}),
			]),
		);
	});

	it("synthesizes done from run.completed when no agent.done was observed", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: "run.completed";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "run.completed",
			sessionId: "sess-1",
			payload: {
				reason: "completed",
				result: {
					finishReason: "completed",
					text: "fallback text",
					iterations: 2,
				},
			},
		});

		expect(agentDoneEvents(events)).toHaveLength(1);
		expect(agentDoneEvents(events)[0]?.payload.event).toMatchObject({
			type: "done",
			reason: "completed",
			text: "fallback text",
			iterations: 2,
		});
		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "ended",
					payload: expect.objectContaining({
						sessionId: "sess-1",
						reason: "completed",
					}),
				}),
			]),
		);
	});

	it("maps hub iteration lifecycle events back to agent events", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: "iteration.started" | "iteration.finished";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "iteration.started",
			sessionId: "sess-1",
			payload: { iteration: 2 },
		});
		onEvent?.({
			version: 1,
			event: "iteration.finished",
			sessionId: "sess-1",
			payload: { iteration: 2, hadToolCalls: true, toolCallCount: 1 },
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: { type: "iteration_start", iteration: 2 },
					}),
				}),
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: {
							type: "iteration_end",
							iteration: 2,
							hadToolCalls: true,
							toolCallCount: 1,
						},
					}),
				}),
			]),
		);
	});

	it("maps hub aborted runs back to aborted agent events", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: "run.aborted";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "run.aborted",
			sessionId: "sess-1",
			payload: {
				snapshot: {
					version: 1,
					sessionId: "sess-1",
					status: "running",
					interactive: true,
				},
			},
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: expect.objectContaining({
							type: "done",
							reason: "aborted",
						}),
					}),
				}),
			]),
		);
		expect(events).not.toContainEqual(
			expect.objectContaining({
				type: "ended",
				payload: expect.objectContaining({ sessionId: "sess-1" }),
			}),
		);
	});

	it("emits ended for terminal interactive hub run events", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: "run.aborted";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "run.aborted",
			sessionId: "sess-1",
			payload: {
				snapshot: {
					version: 1,
					sessionId: "sess-1",
					status: "cancelled",
					interactive: true,
				},
			},
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: expect.objectContaining({
							type: "done",
							reason: "aborted",
						}),
					}),
				}),
				expect.objectContaining({
					type: "ended",
					payload: expect.objectContaining({
						sessionId: "sess-1",
						reason: "aborted",
					}),
				}),
			]),
		);
	});

	it("maps failed hub runs back to error agent events", async () => {
		let onEvent:
			| ((event: {
					version: 1;
					event: "run.failed";
					sessionId: string;
					payload?: Record<string, unknown>;
			  }) => void)
			| undefined;
		subscribeMock.mockImplementation((listener) => {
			onEvent = listener;
			return () => {};
		});
		commandMock.mockResolvedValue({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});
		const events: unknown[] = [];

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
		host.subscribe((event) => events.push(event));

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});

		onEvent?.({
			version: 1,
			event: "run.failed",
			sessionId: "sess-1",
			payload: {
				reason: "error",
				text: "run failed",
				iterations: 2,
			},
		});

		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "agent_event",
					payload: expect.objectContaining({
						event: expect.objectContaining({
							type: "done",
							reason: "error",
							text: "run failed",
							iterations: 2,
						}),
					}),
				}),
				expect.objectContaining({
					type: "ended",
					payload: expect.objectContaining({
						sessionId: "sess-1",
						reason: "error",
					}),
				}),
			]),
		);
	});

	it("forwards image attachments when sending a run", async () => {
		commandMock.mockResolvedValue({ ok: true, payload: { result: undefined } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.runTurn({
			sessionId: "sess-1",
			prompt: "Describe this image",
			userImages: ["data:image/png;base64,aGVsbG8="],
		});

		expect(commandMock).toHaveBeenCalledWith(
			"run.start",
			{
				sessionId: "sess-1",
				input: "Describe this image",
				attachments: {
					userImages: ["data:image/png;base64,aGVsbG8="],
				},
				delivery: undefined,
			},
			"sess-1",
			{ timeoutMs: null },
		);
	});

	it("forwards file attachments when sending a run", async () => {
		commandMock.mockResolvedValue({ ok: true, payload: { result: undefined } });

		const filePath = "/tmp/project/note.md";

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.runTurn({
			sessionId: "sess-1",
			prompt: "Use this file",
			userFiles: [filePath],
		});

		expect(commandMock).toHaveBeenCalledWith(
			"run.start",
			{
				sessionId: "sess-1",
				input: "Use this file",
				attachments: {
					userFiles: [filePath],
				},
				delivery: undefined,
			},
			"sess-1",
			{ timeoutMs: null },
		);
	});

	it("serializes error abort reasons for hub abort commands", async () => {
		commandMock.mockResolvedValue({ ok: true, payload: { applied: true } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.abort(
			"sess-1",
			new Error("Interactive runtime abort requested"),
		);

		expect(commandMock).toHaveBeenCalledWith(
			"run.abort",
			{
				sessionId: "sess-1",
				reason: "Interactive runtime abort requested",
			},
			"sess-1",
		);
	});

	it("reads messages through the hub instead of dereferencing client-local artifact paths", async () => {
		const messages = [
			{
				role: "user",
				content: [{ type: "text", text: "hello from another client" }],
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "hello" }],
			},
		];
		commandMock.mockResolvedValue({ ok: true, payload: { messages } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(host.readSessionMessages(" sess-1 ")).resolves.toEqual(
			messages,
		);
		expect(commandMock).toHaveBeenCalledWith(
			"session.messages",
			{ sessionId: "sess-1" },
			"sess-1",
		);
	});

	it("throws when the hub rejects message reads", async () => {
		const telemetry = { capture: vi.fn() };
		commandMock.mockResolvedValue({
			ok: false,
			error: {
				code: "session_not_found",
				message: "Unknown session: sess-missing",
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({
			url: "ws://127.0.0.1:25463/hub",
			telemetry: telemetry as never,
		});

		await expect(host.readSessionMessages("sess-missing")).rejects.toThrow(
			"Unknown session: sess-missing",
		);
		expect(telemetry.capture).toHaveBeenCalledWith({
			event: "sdk.error",
			properties: expect.objectContaining({
				component: "core",
				operation: "hub.runtime_host.read_session_messages",
				severity: "warn",
				handled: true,
				command: "session.messages",
				sessionId: "sess-missing",
				errorCode: "session_not_found",
				error_message: "Unknown session: sess-missing",
			}),
		});
	});

	it("records rejected compaction state updates as handled errors", async () => {
		const telemetry = { capture: vi.fn() };
		const state = createSessionCompactionState({
			sourceMessages: [{ role: "user", content: "source" }],
			compactedMessages: [{ role: "user", content: "summary" }],
			conversationId: "sess-1",
		});
		commandMock.mockResolvedValue({
			ok: false,
			error: {
				code: "session_wrong_client",
				message: "Session sess-1 is owned by other-client",
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({
			url: "ws://127.0.0.1:25463/hub",
			telemetry: telemetry as never,
		});

		await expect(
			host.updateSessionCompactionState(" sess-1 ", state),
		).resolves.toEqual({ updated: false });
		expect(telemetry.capture).toHaveBeenCalledWith({
			event: "sdk.error",
			properties: expect.objectContaining({
				component: "core",
				operation: "hub.runtime_host.update_session_compaction_state",
				severity: "warn",
				handled: true,
				command: "session.compaction.update",
				sessionId: "sess-1",
				errorCode: "session_wrong_client",
				error_message: "Session sess-1 is owned by other-client",
			}),
		});
	});

	it("treats stale compaction state updates as non-error no-ops", async () => {
		const telemetry = { capture: vi.fn() };
		const state = createSessionCompactionState({
			sourceMessages: [{ role: "user", content: "source" }],
			compactedMessages: [{ role: "user", content: "summary" }],
			conversationId: "sess-1",
		});
		commandMock.mockResolvedValue({
			ok: true,
			payload: { updated: false },
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({
			url: "ws://127.0.0.1:25463/hub",
			telemetry: telemetry as never,
		});

		await expect(
			host.updateSessionCompactionState("sess-1", state),
		).resolves.toEqual({ updated: false });
		expect(telemetry.capture).not.toHaveBeenCalled();
	});

	it("sends session title renames as an explicit title, not folded into metadata", async () => {
		commandMock.mockResolvedValue({ ok: true, payload: { updated: true } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.updateSession("sess-1", { title: "Renamed session" }),
		).resolves.toEqual({ updated: true });
		expect(commandMock).toHaveBeenCalledWith("session.update", {
			sessionId: "sess-1",
			title: "Renamed session",
		});
	});

	it("encodes a metadata clear as an empty record so the hub does not drop it", async () => {
		commandMock.mockResolvedValue({ ok: true, payload: { updated: true } });

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.updateSession("sess-1", { metadata: null });
		expect(commandMock).toHaveBeenCalledWith("session.update", {
			sessionId: "sess-1",
			metadata: {},
		});
	});

	it("throws when the hub rejects settings list", async () => {
		commandMock.mockResolvedValue({
			ok: false,
			error: {
				code: "settings_list_failed",
				message: "Invalid settings list payload",
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(host.listSettings({ cwd: "/tmp/project" })).rejects.toThrow(
			"Invalid settings list payload",
		);
		expect(commandMock).toHaveBeenCalledWith("settings.list", {
			cwd: "/tmp/project",
		});
	});

	it("throws when the hub rejects settings toggle", async () => {
		commandMock.mockResolvedValue({
			ok: false,
			error: {
				code: "settings_toggle_failed",
				message: "Unknown settings type",
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.toggleSetting({ type: "skills", id: "skill-one" }),
		).rejects.toThrow("Unknown settings type");
		expect(commandMock).toHaveBeenCalledWith("settings.toggle", {
			type: "skills",
			id: "skill-one",
		});
	});

	it("detaches active sessions when disposed", async () => {
		commandMock.mockResolvedValueOnce({
			payload: {
				session: {
					sessionId: "sess-1",
					status: "running",
					createdAt: Date.now(),
					updatedAt: Date.now(),
					workspaceRoot: "/tmp/project",
					cwd: "/tmp/project",
				},
			},
		});

		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await host.startSession({
			config: createConfig(),
			source: SessionSource.CLI,
			prompt: "Hey",
		});
		await host.dispose();

		expect(commandMock).toHaveBeenLastCalledWith(
			"session.detach",
			{ sessionId: "sess-1" },
			"sess-1",
		);
		expect(disposeMock).toHaveBeenCalledTimes(1);
	});
});

it("sends atomic first-prompt steering through the Hub without listing the queue", async () => {
	const { HubRuntimeHost } = await import("./hub-runtime-host");
	const result = {
		sessionId: "session",
		prompts: [{ id: "current-head", prompt: "current", delivery: "steer" }],
		updated: true,
	};
	commandMock.mockResolvedValue({ payload: result });
	const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });
	try {
		expect(
			await host.pendingPrompts.steerFirst({ sessionId: "session" }),
		).toMatchObject(result);
		expect(commandMock).toHaveBeenCalledExactlyOnceWith(
			"session.steer_first_pending_prompt",
			{ sessionId: "session" },
			"session",
		);
	} finally {
		await host.dispose();
	}
});

describe("HubRuntimeHost MCP Apps commands", () => {
	beforeEach(() => {
		commandMock.mockReset();
	});

	it("sends MCP Apps requests as session-scoped hub commands", async () => {
		const binding = {
			serverName: "weather",
			toolName: "show_weather",
			resourceUri: "ui://weather/view.html",
		};
		commandMock
			.mockResolvedValueOnce({ ok: true, payload: { binding } })
			.mockResolvedValueOnce({
				ok: true,
				payload: { result: { contents: [] } },
			})
			.mockResolvedValueOnce({
				ok: true,
				payload: { result: { content: [] } },
			});
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.resolveMcpAppTool("sess-1", "weather__show_weather"),
		).resolves.toEqual(binding);
		await expect(
			host.readMcpAppResource("sess-1", {
				serverName: "weather",
				uri: "ui://weather/view.html",
			}),
		).resolves.toEqual({ contents: [] });
		await expect(
			host.callMcpAppTool("sess-1", {
				serverName: "weather",
				toolName: "refresh_view",
				arguments: { city: "Lisbon" },
			}),
		).resolves.toEqual({ content: [] });

		expect(commandMock.mock.calls).toEqual([
			[
				"session.mcp_apps.resolve_tool",
				{ sessionId: "sess-1", toolName: "weather__show_weather" },
				"sess-1",
				{ timeoutMs: null },
			],
			[
				"session.mcp_apps.read_resource",
				{
					sessionId: "sess-1",
					serverName: "weather",
					uri: "ui://weather/view.html",
				},
				"sess-1",
				{ timeoutMs: null },
			],
			[
				"session.mcp_apps.call_tool",
				{
					sessionId: "sess-1",
					serverName: "weather",
					toolName: "refresh_view",
					arguments: { city: "Lisbon" },
				},
				"sess-1",
				{ timeoutMs: null, retryAfterDispatch: false },
			],
		]);
	});

	it("resolves no app tool when the hub does not support MCP Apps", async () => {
		commandMock.mockRejectedValue(
			Object.assign(
				new Error(
					"Unsupported hub schedule command: session.mcp_apps.resolve_tool",
				),
				{ code: "unsupported_command" },
			),
		);
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.resolveMcpAppTool("sess-1", "weather__show_weather"),
		).resolves.toBeUndefined();
	});

	it("surfaces hub errors from MCP Apps commands", async () => {
		commandMock.mockResolvedValue({
			ok: false,
			error: {
				code: "mcp_apps_call_tool_failed",
				message: "cannot be called by an app",
			},
		});
		const { HubRuntimeHost } = await import("./hub-runtime-host");
		const host = new HubRuntimeHost({ url: "ws://127.0.0.1:25463/hub" });

		await expect(
			host.callMcpAppTool("sess-1", {
				serverName: "weather",
				toolName: "summarize",
			}),
		).rejects.toThrow("cannot be called by an app");
	});
});
