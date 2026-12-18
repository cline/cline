import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionNotFoundError } from "@cline/core";
import { resolveClineDir, setClineDir } from "@cline/shared/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClineProviderRemovedError } from "../webview/lib/cline-provider-stage";
import { materializeUserFiles } from "./attachments";
import {
	buildSessionConnectionUpdate,
	consumeWorkspaceMetadata,
	createDesktopMistakeLimitPrompt,
	createDesktopMistakeRecovery,
	handleChatSessionCommand,
	hasProviderChanged,
	mergeSessionConfig,
	prewarmWorkspaceMetadata,
	resolveDesktopSessionMode,
	rewriteDesktopTeamPrompt,
	shouldUpdateSessionConnection,
	WORKSPACE_METADATA_PREWARM_TTL_MS,
} from "./chat-session";
import {
	getEnvironmentContext,
	handleCoreSessionEvent,
	requestSidecarAskQuestion,
	resolveSidecarAskQuestion,
} from "./context";
import * as sessionPaths from "./paths";
import {
	cleanupCloudHandoffGates,
	enableCloudHandoffGates,
	localRuntimeContext,
	localSessionManager,
	useIsolatedTrustList,
} from "./session-test-helpers";
import type { SidecarContext } from "./types";

afterEach(cleanupCloudHandoffGates);

const stageFlags = vi.hoisted(() => ({
	refresh: vi.fn(
		async (): Promise<{
			flags: Record<string, never>;
			clineProviderStage?: { stage: "paused" | "warning" | "removed" };
		}> => ({ flags: {} }),
	),
}));
vi.mock("./feature-flags", async (importOriginal) => ({
	...(await importOriginal<typeof import("./feature-flags")>()),
	refreshDesktopFeatureFlags: stageFlags.refresh,
}));
beforeEach(() => stageFlags.refresh.mockResolvedValue({ flags: {} }));
const removedStage = () =>
	stageFlags.refresh.mockResolvedValue({
		flags: {},
		clineProviderStage: { stage: "removed" },
	});

describe("Cline provider removed stage", () => {
	it.each([
		"cline",
		"cline-pass",
	])("rejects new %s tasks before starting a runtime", async (provider) => {
		removedStage();
		const start = vi.fn();
		const ctx = {
			...localRuntimeContext({ start }),
			liveSessions: new Map(),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, { action: "start", config: { provider } }),
		).rejects.toBeInstanceOf(ClineProviderRemovedError);
		expect(start).not.toHaveBeenCalled();
	});

	it.each([
		"hello",
		"/compact",
	])("blocks resumed execution (%s) without changing the session", async (prompt) => {
		removedStage();
		const send = vi.fn();
		const session = {
			config: { provider: "cline-pass" },
			messages: [{ role: "user", content: "saved" }],
		};
		const before = structuredClone(session);
		const ctx = {
			...localRuntimeContext({ send }, { sessionIds: ["saved"] }),
			liveSessions: new Map([["saved", session]]),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId: "saved",
				prompt,
			}),
		).rejects.toBeInstanceOf(ClineProviderRemovedError);
		expect(send).not.toHaveBeenCalled();
		expect(session).toEqual(before);
	});

	it("checks before tearing down a running session for a provider switch", async () => {
		removedStage();
		const stop = vi.fn();
		const start = vi.fn();
		const session = {
			config: { provider: "anthropic" },
			messages: [],
			busy: false,
		};
		const ctx = {
			...localRuntimeContext({ stop, start }, { sessionIds: ["saved"] }),
			liveSessions: new Map([["saved", session]]),
			restoringWorkspacePaths: new Set(),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId: "saved",
				prompt: "hi",
				config: { provider: "cline" },
			}),
		).rejects.toBeInstanceOf(ClineProviderRemovedError);
		expect(stop).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
		expect(session.config.provider).toBe("anthropic");
	});

	it("checks the saved provider when a session is not attached", async () => {
		removedStage();
		const get = vi.fn(async () => ({ provider: "cline" }));
		const ctx = {
			...localRuntimeContext({ get }, { sessionIds: ["saved"] }),
			liveSessions: new Map(),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId: "saved",
				prompt: "resume",
			}),
		).rejects.toBeInstanceOf(ClineProviderRemovedError);
		expect(get).toHaveBeenCalledWith("saved");
	});

	it("blocks checkpoint restore with a Cline provider", async () => {
		removedStage();
		const restore = vi.fn();
		const ctx = {
			...localRuntimeContext({ restore }, { sessionIds: ["saved"] }),
			liveSessions: new Map(),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, {
				action: "restore_checkpoint",
				sessionId: "saved",
				checkpointRunCount: 1,
				config: { provider: "cline", cwd: "/workspace" },
			}),
		).rejects.toBeInstanceOf(ClineProviderRemovedError);
		expect(restore).not.toHaveBeenCalled();
	});
});

const {
	createContextCompactionPrepareTurnMock,
	pluginCommandReplies,
	runPluginSlashCommandMock,
} = vi.hoisted(() => ({
	createContextCompactionPrepareTurnMock: vi.fn(),
	/** Replies for plugin slash commands by prompt; any other prompt runs the real command. */
	pluginCommandReplies: new Map<
		string,
		Promise<{ reply?: string; submitPrompt?: string }>
	>(),
	runPluginSlashCommandMock: vi.fn(),
}));

vi.mock("@cline/core", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@cline/core")>();
	createContextCompactionPrepareTurnMock.mockImplementation(
		actual.createContextCompactionPrepareTurn,
	);
	return {
		...actual,
		createContextCompactionPrepareTurn: createContextCompactionPrepareTurnMock,
	};
});

vi.mock("./plugin-commands", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./plugin-commands")>();
	runPluginSlashCommandMock.mockImplementation(
		async (...args: Parameters<typeof actual.runPluginSlashCommand>) =>
			(await pluginCommandReplies.get(args[1].prompt)) ??
			(await actual.runPluginSlashCommand(...args)),
	);
	return { ...actual, runPluginSlashCommand: runPluginSlashCommandMock };
});

describe("resolveDesktopSessionMode", () => {
	it("does not turn auto-approved Act sessions into Yolo sessions", () => {
		expect(
			resolveDesktopSessionMode({ mode: "act", autoApproveTools: true }),
		).toBe("act");
		expect(resolveDesktopSessionMode({ autoApproveTools: true })).toBe("act");
	});

	it("preserves explicit Plan and Yolo modes", () => {
		expect(resolveDesktopSessionMode({ mode: "plan" })).toBe("plan");
		expect(resolveDesktopSessionMode({ mode: "yolo" })).toBe("yolo");
	});
});

describe("rewriteDesktopTeamPrompt", () => {
	it("rewrites /team for the core runtime", () => {
		expect(
			rewriteDesktopTeamPrompt("/team inspect the app", {
				disabledTools: new Set(),
			}),
		).toBe(
			'<user_command slash="team">spawn a team of agents for the following task: inspect the app</user_command>',
		);
	});

	it("rejects /team when the Teams tool is disabled", () => {
		expect(() =>
			rewriteDesktopTeamPrompt("/team inspect the app", {
				disabledTools: new Set(["teams"]),
			}),
		).toThrow("Agent teams are disabled");
	});

	it("rejects /team when the mode's tool preset has no team tools", () => {
		expect(() =>
			rewriteDesktopTeamPrompt("/team inspect the app", {
				mode: "yolo",
				disabledTools: new Set(),
			}),
		).toThrow("Agent teams are not available in yolo mode");
	});

	it("accepts /team in act and plan modes", () => {
		for (const mode of ["act", "plan", undefined]) {
			expect(
				rewriteDesktopTeamPrompt("/team inspect the app", {
					mode,
					disabledTools: new Set(),
				}),
			).toContain('<user_command slash="team">');
		}
	});
});
/** Adds a webview socket to the context; returns the payloads it received for an event. */
function recordEvents(
	ctx: SidecarContext,
): (name: string) => Array<Record<string, unknown>> {
	const send = vi.fn();
	ctx.wsClients.add({ send } as never);
	return (name) =>
		send.mock.calls
			.map(
				([encoded]) =>
					JSON.parse(String(encoded)) as {
						event: { name: string; payload: Record<string, unknown> };
					},
			)
			.filter((message) => message.event.name === name)
			.map((message) => message.event.payload);
}

describe("starting SSH sessions", () => {
	const sessionId = "session-new-ssh";
	const environmentId = "ssh-test";
	const transcript = [{ role: "user" as const, content: "earlier prompt" }];

	function setup() {
		const readMessages = vi.fn(async () => transcript);
		const start = vi.fn(async (_input: unknown) => ({
			sessionId,
			manifest: { cwd: "/remote/project", workspace_root: "/remote/project" },
		}));
		const ctx = {
			liveSessions: new Map(),
			sessionEnvironmentIds: new Map(),
			runtimeBindings: new Map([
				[
					environmentId,
					{
						environmentId,
						kind: "ssh",
						sessionManager: { readMessages, start },
					},
				],
			]),
		} as unknown as SidecarContext;
		const config = { sessionId, environmentId };
		return {
			ctx: getEnvironmentContext(ctx, environmentId),
			config,
			readMessages,
			start,
		};
	}

	it.each([
		new SessionNotFoundError(sessionId),
		Object.assign(new Error(`Unknown session: ${sessionId}`), {
			code: "session_not_found",
		}),
	])("creates a fresh remote session when history is missing (%s)", async (error) => {
		const { ctx, config, readMessages, start } = setup();
		readMessages.mockRejectedValueOnce(error);

		await expect(
			handleChatSessionCommand(ctx, { action: "start", config }),
		).resolves.toMatchObject({ sessionId, environmentId });

		expect(readMessages).toHaveBeenCalledWith(sessionId);
		expect(start).toHaveBeenCalledOnce();
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ sessionId }),
			}),
		);
		expect(start.mock.calls[0]?.[0]).not.toHaveProperty("initialMessages");
		expect(ctx.liveSessions.get(sessionId)?.messages).toEqual([]);
		expect(ctx.sessionEnvironmentIds.get(sessionId)).toBe(environmentId);
	});

	it.each([
		["warning", "cline"],
		["removed", "anthropic"],
	] as const)("allows the %s stage with %s", async (stage, provider) => {
		stageFlags.refresh.mockResolvedValue({
			flags: {},
			clineProviderStage: { stage },
		});
		const { ctx, config, start } = setup();
		await handleChatSessionCommand(ctx, {
			action: "start",
			config: { ...config, provider },
		});
		expect(start).toHaveBeenCalledOnce();
	});

	it("preserves existing remote history when starting a session", async () => {
		const { ctx, config, start } = setup();
		await handleChatSessionCommand(ctx, { action: "start", config });
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ initialMessages: transcript }),
		);
		expect(ctx.liveSessions.get(sessionId)?.messages).toEqual(transcript);
	});

	it("propagates other read failures without creating a session", async () => {
		const { ctx, config, readMessages, start } = setup();
		const error = Object.assign(new Error("Hub disconnected"), {
			code: "hub_command_timeout",
		});
		readMessages.mockRejectedValueOnce(error);
		await expect(
			handleChatSessionCommand(ctx, { action: "start", config }),
		).rejects.toBe(error);
		expect(start).not.toHaveBeenCalled();
		expect(ctx.liveSessions.size).toBe(0);
	});

	it("declares no plugin UI slots, since remote sessions get no tray", async () => {
		const { ctx, config, start } = setup();
		await handleChatSessionCommand(ctx, { action: "start", config });
		expect(start.mock.calls[0]?.[0]).not.toHaveProperty("uiSlots");
	});

	it("uses explicit initial messages without reading remote history", async () => {
		const { ctx, config, readMessages, start } = setup();
		await handleChatSessionCommand(ctx, {
			action: "start",
			config: { ...config, initialMessages: transcript },
		});
		expect(readMessages).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ initialMessages: transcript }),
		);
		// The hub sends config and top-level initialMessages in one frame, so a
		// second copy in config doubles it past the hub's 16 MiB limit.
		expect(
			(start.mock.calls[0]?.[0] as { config: object }).config,
		).not.toHaveProperty("initialMessages");
	});
});

describe("plugin UI slot catalog", () => {
	const sourceSessionId = "catalog-source";
	const workspaceRoot = "/workspace/project";
	const model = { provider: "cline", model: "anthropic/claude-sonnet-4.6" };
	const transcript = [
		{ role: "user" as const, content: "first prompt" },
		{ role: "assistant" as const, content: "first response" },
	];
	const desktopCatalog = { uiSlots: ["composer.suggestions"] };
	let dataDir: string;
	let originalDataDir: string | undefined;

	useIsolatedTrustList([workspaceRoot]);

	beforeEach(() => {
		originalDataDir = process.env.CLINE_SESSION_DATA_DIR;
		dataDir = mkdtempSync(join(tmpdir(), "cline-ui-slots-"));
		process.env.CLINE_SESSION_DATA_DIR = dataDir;
	});

	afterEach(() => {
		if (originalDataDir === undefined) {
			delete process.env.CLINE_SESSION_DATA_DIR;
		} else {
			process.env.CLINE_SESSION_DATA_DIR = originalDataDir;
		}
		rmSync(dataDir, { recursive: true, force: true });
	});

	function createCatalogContext() {
		const start = vi.fn(async (_input?: unknown) => ({
			sessionId: "catalog-started",
			manifest: { cwd: workspaceRoot, workspace_root: workspaceRoot },
		}));
		const pluginUiInvoke = vi.fn(async (_input?: unknown) => ({
			outcome: "ok",
		}));
		const restore = vi.fn(async (_input?: unknown) => ({
			sessionId: "catalog-restored",
			messages: transcript,
			checkpoint: { ref: "first", createdAt: 1, runCount: 1 },
		}));
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: { ...model, cwd: workspaceRoot },
						messages: transcript,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			pendingApprovals: new Map(),
			pendingQuestions: new Map(),
			streamIndices: new Map(),
			wsClients: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						source: "desktop",
						status: "completed",
						...model,
						cwd: workspaceRoot,
						workspaceRoot,
						metadata: {
							checkpoint: {
								latest: { ref: "first", createdAt: 1, runCount: 1 },
								history: [{ ref: "first", createdAt: 1, runCount: 1 }],
							},
						},
					})),
					readMessages: vi.fn(async () => transcript),
					restore,
					start,
					pendingPrompts: { list: vi.fn(async () => []) },
					pluginUi: { invoke: pluginUiInvoke },
				},
				{ sessionIds: [sourceSessionId], workspaceRoot },
			),
		} as unknown as SidecarContext;
		return { ctx, pluginUiInvoke, restore, start };
	}

	function recordViewer(ctx: SidecarContext, sessionId: string): void {
		ctx.pluginUiViews = new Map([
			[
				sessionId,
				{ environmentId: "local", sockets: new Set([{ send: vi.fn() }]) },
			],
		]);
	}

	it("declares the tray when it starts a local session", async () => {
		const { ctx, start } = createCatalogContext();
		await handleChatSessionCommand(ctx, { action: "start", config: model });
		expect(start.mock.calls[0]?.[0]).toMatchObject(desktopCatalog);
	});

	it("attaches the viewer a reopened chat recorded before its same-id start", async () => {
		const reopenedSessionId = "catalog-reopened";
		const { ctx, pluginUiInvoke, start } = createCatalogContext();
		start.mockResolvedValueOnce({
			sessionId: reopenedSessionId,
			manifest: { cwd: workspaceRoot, workspace_root: workspaceRoot },
		});
		recordViewer(ctx, reopenedSessionId);

		await handleChatSessionCommand(ctx, {
			action: "start",
			config: { ...model, sessionId: reopenedSessionId },
		});

		await vi.waitFor(() => expect(pluginUiInvoke).toHaveBeenCalledOnce());
		expect(pluginUiInvoke).toHaveBeenCalledWith({
			sessionId: reopenedSessionId,
			slot: "composer.suggestions",
			action: { verb: "attach", surface: "desktop" },
		});
		expect(pluginUiInvoke.mock.invocationCallOrder[0]).toBeGreaterThan(
			start.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
		);
	});

	it("does not attach for a started session no webview views", async () => {
		const { ctx, pluginUiInvoke } = createCatalogContext();
		recordViewer(ctx, "another-session");

		await handleChatSessionCommand(ctx, { action: "start", config: model });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(pluginUiInvoke).not.toHaveBeenCalled();
	});

	it("declares the tray on the restore a message edit forks through", async () => {
		const { ctx, restore } = createCatalogContext();
		await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			forkBeforeRunCount: 1,
			config: model,
		});
		expect(restore.mock.calls[0]?.[0]).toMatchObject({
			start: desktopCatalog,
		});
	});

	it("declares the tray on a plain fork's start", async () => {
		const { ctx, start } = createCatalogContext();
		await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			config: model,
		});
		expect(start.mock.calls[0]?.[0]).toMatchObject(desktopCatalog);
	});

	it("declares the tray on the session a checkpoint restore starts", async () => {
		const { ctx, restore } = createCatalogContext();
		await handleChatSessionCommand(ctx, {
			action: "restore_checkpoint",
			sessionId: sourceSessionId,
			checkpointRunCount: 1,
			config: { ...model, cwd: workspaceRoot },
		});
		expect(restore.mock.calls[0]?.[0]).toMatchObject({
			start: desktopCatalog,
		});
	});
});

describe("buildSessionConnectionUpdate", () => {
	it("does not clear reasoning settings when config omits reasoning fields", () => {
		const update = buildSessionConnectionUpdate({
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
		});

		expect(update).toEqual({
			providerId: "cline",
			modelId: "anthropic/claude-sonnet-4.6",
		});
		expect(Object.hasOwn(update, "thinking")).toBe(false);
		expect(Object.hasOwn(update, "reasoningEffort")).toBe(false);
		expect(Object.hasOwn(update, "thinkingBudgetTokens")).toBe(false);
	});

	it("clears reasoning settings when thinking is explicitly disabled", () => {
		expect(
			buildSessionConnectionUpdate({
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				thinking: false,
			}),
		).toEqual({
			providerId: "cline",
			modelId: "anthropic/claude-sonnet-4.6",
			thinking: false,
			reasoningEffort: null,
			thinkingBudgetTokens: null,
		});
	});

	it("updates explicit reasoning settings without clearing omitted settings", () => {
		const update = buildSessionConnectionUpdate({
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
			reasoningEffort: "high",
		});

		expect(update).toEqual({
			providerId: "cline",
			modelId: "anthropic/claude-sonnet-4.6",
			thinking: true,
			reasoningEffort: "high",
		});
		expect(Object.hasOwn(update, "thinkingBudgetTokens")).toBe(false);
	});

	it("passes the max level through to the session", () => {
		expect(
			buildSessionConnectionUpdate({
				provider: "nvidia",
				model: "moonshotai/kimi-k3",
				reasoningEffort: "max",
			}),
		).toMatchObject({ thinking: true, reasoningEffort: "max" });
	});
});

describe("shouldUpdateSessionConnection", () => {
	it("skips the redundant connection update on the first send", () => {
		const config = {
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
			thinking: true,
			reasoningEffort: "high",
		};

		expect(shouldUpdateSessionConnection(config, { ...config })).toBe(false);
	});

	it("updates the connection when the selected reasoning level changes", () => {
		const current = {
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
			thinking: true,
			reasoningEffort: "low",
		};

		expect(
			shouldUpdateSessionConnection(current, {
				...current,
				reasoningEffort: "high",
			}),
		).toBe(true);
	});
});

describe("hasProviderChanged", () => {
	it("distinguishes provider switches from model switches", () => {
		expect(
			hasProviderChanged(
				{ provider: "cline", model: "anthropic/claude-sonnet-4.6" },
				{ provider: "openai-codex", model: "gpt-5.3-codex" },
			),
		).toBe(true);
		expect(
			hasProviderChanged(
				{ provider: "cline", model: "anthropic/claude-sonnet-4.6" },
				{ provider: "cline", model: "openai/gpt-5.3-codex" },
			),
		).toBe(false);
	});

	it("honors a providerId-only update when the stored config uses provider", () => {
		const current = {
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
		};
		const update = {
			providerId: "openai-codex",
			modelId: "gpt-5.3-codex",
		};

		expect(hasProviderChanged(current, update)).toBe(true);
		expect(mergeSessionConfig(current, update)).toMatchObject({
			provider: "openai-codex",
			providerId: "openai-codex",
			model: "gpt-5.3-codex",
			modelId: "gpt-5.3-codex",
		});
	});
});

describe("pathless session starts", () => {
	it("omits workspace paths and returns the SDK-resolved chat workspace", async () => {
		const start = vi.fn(
			async (input: {
				config: Record<string, unknown>;
				localRuntime?: {
					extensionContext?: {
						client?: Record<string, unknown>;
						user?: Record<string, unknown>;
					};
				};
			}) => {
				expect(input.config).not.toHaveProperty("cwd");
				expect(input.config).not.toHaveProperty("workspaceRoot");
				expect(input.config).not.toHaveProperty("enableSpawnAgent");
				expect(input.config).not.toHaveProperty("enableAgentTeams");
				expect(input.config).toMatchObject({
					checkpoint: { enabled: true },
					compaction: { enabled: true },
				});
				expect(input.localRuntime?.extensionContext?.client).toMatchObject({
					name: "cline-desktop",
					platform: "Cline Desktop",
				});
				expect(input.localRuntime?.extensionContext?.user).toEqual({
					distinctId: "account-1",
					accountId: "account-1",
					organizationId: "org-1",
				});
				return {
					sessionId: "session-pathless",
					manifest: {
						cwd: "/home/host/.cline/data/workspaces/chat",
						workspace_root: "/home/host/.cline/data/workspaces/chat",
					},
					manifestPath: "/tmp/session-pathless.json",
					messagesPath: "/tmp/session-pathless.messages.json",
				};
			},
		);
		const ctx = {
			liveSessions: new Map(),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext({ start }),
			telemetryUser: {
				distinctId: "account-1",
				accountId: "account-1",
				organizationId: "org-1",
			},
		} as unknown as SidecarContext;

		const result = (await handleChatSessionCommand(ctx, {
			action: "start",
			config: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				enableTools: true,
				// Legacy desktop capability flags must not override the SDK's
				// current tool preset or global tool customizations.
				enableSpawn: false,
				enableTeams: false,
			},
		})) as {
			sessionId: string;
			cwd: string;
			workspaceRoot: string;
		};

		expect(result).toEqual({
			sessionId: "session-pathless",
			cwd: "/home/host/.cline/data/workspaces/chat",
			workspaceRoot: "/home/host/.cline/data/workspaces/chat",
			environmentId: "local",
		});
		expect(ctx.liveSessions.get("session-pathless")?.config).toMatchObject({
			cwd: "/home/host/.cline/data/workspaces/chat",
			workspaceRoot: "/home/host/.cline/data/workspaces/chat",
		});
	});
});

describe("untrusted workspace starts", () => {
	useIsolatedTrustList();

	it("refuses to start a local session in an untrusted folder", async () => {
		const start = vi.fn();
		const ctx = {
			liveSessions: new Map(),
			...localRuntimeContext({ start }),
		} as unknown as SidecarContext;
		for (const workspace of [
			{ cwd: "/untrusted/project" },
			{ cwd: "", workspaceRoot: "/untrusted/project" },
		]) {
			await expect(
				handleChatSessionCommand(ctx, {
					action: "start",
					config: { provider: "cline", model: "m", ...workspace },
				}),
			).rejects.toThrow("Workspace is not trusted: /untrusted/project");
		}
		expect(start).not.toHaveBeenCalled();
	});

	it("refuses to fork a session saved in an untrusted folder", async () => {
		const sessionId = "untrusted-source-session";
		const start = vi.fn();
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{ config: {}, messages: [{ role: "user", content: "hi" }] },
				],
			]),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({ sessionId, cwd: "/untrusted/project" })),
					start,
				},
				{ sessionIds: [sessionId] },
			),
		} as unknown as SidecarContext;
		await expect(
			handleChatSessionCommand(ctx, { action: "fork", sessionId }),
		).rejects.toThrow("Workspace is not trusted: /untrusted/project");
		expect(start).not.toHaveBeenCalled();
	});
});

describe("environment-bound session attach", () => {
	it("does not fall through to another host when the requested environment lacks the session", async () => {
		const sessionId = "same-session-id";
		const localGet = vi.fn(async () => ({
			sessionId,
			status: "completed",
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
			cwd: "/local/project",
			workspaceRoot: "/local/project",
		}));
		const remoteGet = vi.fn(async () => undefined);
		const ctx = {
			liveSessions: new Map(),
			sessionEnvironmentIds: new Map([[sessionId, "local"]]),
			activeEnvironmentId: "local",
			runtimeBindings: new Map([
				[
					"local",
					{
						environmentId: "local",
						kind: "local",
						workspaceRoot: "/local/project",
						sessionManager: { get: localGet },
						hubClient: { command: vi.fn() },
						unsubscribeSessionEvents: () => {},
					},
				],
				[
					"pi-host",
					{
						environmentId: "pi-host",
						kind: "ssh",
						workspaceRoot: "/home/pi",
						sessionManager: { get: remoteGet },
						hubClient: { command: vi.fn() },
						unsubscribeSessionEvents: () => {},
					},
				],
			]),
		} as unknown as SidecarContext;

		await expect(
			handleChatSessionCommand(ctx, {
				action: "attach",
				sessionId,
				config: { environmentId: "pi-host" },
			}),
		).rejects.toThrow(`Session ${sessionId} not found`);
		expect(remoteGet).toHaveBeenCalledWith(sessionId);
		expect(localGet).not.toHaveBeenCalled();
	});

	it.each([
		["keeps its turn start while the Hub reports it running", "running", true],
		["drops its turn start once the Hub reports it idle", "idle", false],
	])("keeps a re-attached chat's plugin UI orders, and %s", async (_, status, keepsTurn) => {
		const sessionId = "reattached-session";
		const orders = new Map([["composer.suggestions", { epoch: 1, seq: 5 }]]);
		const turnStart = new Map(orders);
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{
						config: {},
						messages: [],
						promptsInQueue: [],
						busy: true,
						startedAt: 0,
						status: "running",
						pluginUiOrders: orders,
						pluginUiTurnStart: turnStart,
					},
				],
			]),
			sessionEnvironmentIds: new Map([[sessionId, "local"]]),
			activeEnvironmentId: "local",
			runtimeBindings: new Map([
				[
					"local",
					{
						environmentId: "local",
						kind: "local",
						workspaceRoot: "/local/project",
						sessionManager: {
							get: vi.fn(async () => ({
								sessionId,
								status,
								provider: "cline",
								model: "anthropic/claude-sonnet-4.6",
								cwd: "/local/project",
								workspaceRoot: "/local/project",
							})),
						},
						hubClient: { command: vi.fn() },
						unsubscribeSessionEvents: () => {},
					},
				],
			]),
		} as unknown as SidecarContext;

		await handleChatSessionCommand(ctx, { action: "attach", sessionId });

		const reattached = ctx.liveSessions.get(sessionId);
		expect(reattached?.pluginUiOrders).toBe(orders);
		expect(reattached?.pluginUiTurnStart).toBe(
			keepsTurn ? turnStart : undefined,
		);
	});
});

describe("session forks", () => {
	useIsolatedTrustList(["/workspace/project"]);

	it("restores the selected workspace checkpoint before forking for message editing", async () => {
		const sourceSessionId = `source-fork-${Date.now()}`;
		const sourceMessages = [
			{ role: "user" as const, content: "first prompt" },
			{ role: "assistant" as const, content: "first response" },
			{ role: "user" as const, content: "prompt to edit" },
			{ role: "assistant" as const, content: "response to replace" },
		];
		const expectedMessages = sourceMessages.slice(0, 2);
		const start = vi.fn(async () => ({ sessionId: "edited-fork" }));
		const restore = vi.fn(async () => ({
			sessionId: "edited-fork",
			messages: sourceMessages.slice(0, 3),
			checkpoint: {
				ref: "second",
				createdAt: 2,
				runCount: 2,
			},
		}));
		const readMessages = vi.fn(async () => expectedMessages);
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {
							provider: "cline",
							model: "anthropic/claude-sonnet-4.6",
						},
						messages: sourceMessages,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "completed",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						source: "desktop",
						status: "completed",
						provider: "cline",
						model: "anthropic/claude-sonnet-4.6",
						cwd: "/workspace/project",
						workspaceRoot: "/workspace/project",
						metadata: {
							checkpoint: {
								latest: { ref: "second", createdAt: 2, runCount: 2 },
								history: [
									{ ref: "first", createdAt: 1, runCount: 1 },
									{ ref: "second", createdAt: 2, runCount: 2 },
								],
							},
						},
					})),
					readMessages,
					restore,
					start,
				},
				{ sessionIds: [sourceSessionId] },
			),
			streamIndices: new Map(),
			wsClients: new Set(),
		} as unknown as SidecarContext;

		const result = (await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			forkBeforeRunCount: 2,
			config: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
			},
		})) as { sessionId: string; messages: unknown[] };

		expect(restore).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId: sourceSessionId,
				checkpointRunCount: 2,
				cwd: "/workspace/project",
				restore: {
					messages: true,
					workspace: true,
					omitCheckpointMessageFromSession: true,
				},
				start: expect.objectContaining({
					sessionMetadata: expect.objectContaining({
						fork: expect.objectContaining({
							forkedFromSessionId: sourceSessionId,
							beforeRunCount: 2,
						}),
					}),
				}),
			}),
		);
		expect(start).not.toHaveBeenCalled();
		expect(readMessages).toHaveBeenCalledWith("edited-fork");
		expect(result).toEqual({
			sessionId: "edited-fork",
			forkedFromSessionId: sourceSessionId,
		});
		expect(ctx.liveSessions.get("edited-fork")?.messages).toEqual(
			expectedMessages,
		);
		expect(ctx.restoringWorkspacePaths.size).toBe(0);
	});

	it("holds the workspace lock for the full edit restore", async () => {
		const sourceSessionId = `locking-source-${Date.now()}`;
		const siblingSessionId = `locking-sibling-${Date.now()}`;
		const sourceMessages = [
			{ role: "user" as const, content: "first prompt" },
			{ role: "assistant" as const, content: "first response" },
		];
		let releaseRestore = () => {};
		const restoreGate = new Promise<void>((resolve) => {
			releaseRestore = resolve;
		});
		let markRestoreStarted = () => {};
		const restoreStarted = new Promise<void>((resolve) => {
			markRestoreStarted = resolve;
		});
		const send = vi.fn();
		const restore = vi.fn(async () => {
			markRestoreStarted();
			await restoreGate;
			return {
				sessionId: "locked-edited-fork",
				messages: sourceMessages,
				checkpoint: { ref: "first", createdAt: 1, runCount: 1 },
			};
		});
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {
							provider: "cline",
							model: "anthropic/claude-sonnet-4.6",
							cwd: "/workspace/project",
						},
						messages: sourceMessages,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
				[
					siblingSessionId,
					{
						config: { workspaceRoot: "/workspace/project/." },
						messages: [],
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						source: "desktop",
						status: "completed",
						provider: "cline",
						model: "anthropic/claude-sonnet-4.6",
						cwd: "/workspace/project",
						workspaceRoot: "/workspace/project",
						metadata: {
							checkpoint: {
								latest: { ref: "first", createdAt: 1, runCount: 1 },
								history: [{ ref: "first", createdAt: 1, runCount: 1 }],
							},
						},
					})),
					readMessages: vi.fn(async () => sourceMessages),
					restore,
					send,
				},
				{ sessionIds: [sourceSessionId, siblingSessionId] },
			),
			streamIndices: new Map(),
			wsClients: new Set(),
		} as unknown as SidecarContext;

		const fork = handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			forkBeforeRunCount: 1,
		});
		await restoreStarted;
		try {
			expect(ctx.restoringWorkspacePaths).toEqual(
				new Set(["/workspace/project"]),
			);
			await expect(
				handleChatSessionCommand(ctx, {
					action: "send",
					sessionId: siblingSessionId,
					prompt: "race",
				}),
			).rejects.toThrow(
				"Cannot send a prompt while the session workspace is being restored",
			);
			expect(send).not.toHaveBeenCalled();
		} finally {
			releaseRestore();
		}

		await expect(fork).resolves.toMatchObject({
			sessionId: "locked-edited-fork",
		});
		expect(ctx.restoringWorkspacePaths.size).toBe(0);
	});

	it("forks trimmed messages without restoring when the edited run has no checkpoint", async () => {
		const sourceSessionId = `source-imported-fork-${Date.now()}`;
		const sourceMessages = [
			{ role: "user" as const, content: "imported prompt" },
			{ role: "assistant" as const, content: "imported response" },
			{ role: "user" as const, content: "prompt to edit" },
			{ role: "assistant" as const, content: "response to replace" },
		];
		const expectedMessages = sourceMessages.slice(0, 2);
		const start = vi.fn(async () => ({ sessionId: "imported-fork" }));
		const restore = vi.fn(async () => {
			throw new Error("restore must not run without a checkpoint");
		});
		const readMessages = vi.fn(async () => expectedMessages);
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {
							provider: "cline",
							model: "anthropic/claude-sonnet-4.6",
						},
						messages: sourceMessages,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "completed",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext({
				get: vi.fn(async () => ({
					sessionId: sourceSessionId,
					source: "desktop",
					status: "completed",
					provider: "cline",
					model: "anthropic/claude-sonnet-4.6",
					cwd: "/workspace/project",
					workspaceRoot: "/workspace/project",
					metadata: {
						importedFrom: { tool: "codex", sourceId: "cdx-1" },
					},
				})),
				readMessages,
				restore,
				start,
			}),
			streamIndices: new Map(),
			wsClients: new Set(),
		} as unknown as SidecarContext;

		const result = (await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			forkBeforeRunCount: 2,
			config: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
			},
		})) as { sessionId: string };

		expect(restore).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({
				initialMessages: expectedMessages,
				sessionMetadata: expect.objectContaining({
					fork: expect.objectContaining({
						forkedFromSessionId: sourceSessionId,
						beforeRunCount: 2,
					}),
				}),
			}),
		);
		expect(result.sessionId).toBe("imported-fork");
		expect(ctx.liveSessions.has(sourceSessionId)).toBe(false);
		expect(ctx.liveSessions.get("imported-fork")?.messages).toEqual(
			expectedMessages,
		);
		expect(ctx.restoringWorkspacePaths.size).toBe(0);
	});

	it("keeps a full-history fork on the current workspace and cancels source questions", async () => {
		const sourceSessionId = `source-full-fork-${Date.now()}`;
		const sourceMessages = [
			{ role: "user" as const, content: "first prompt" },
			{ role: "assistant" as const, content: "first response" },
		];
		const start = vi.fn(async () => ({ sessionId: "full-fork" }));
		const restore = vi.fn();
		const readMessages = vi.fn(async () => sourceMessages);
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {
							provider: "cline",
							model: "anthropic/claude-sonnet-4.6",
						},
						messages: sourceMessages,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "completed",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						source: "desktop",
						status: "completed",
						provider: "cline",
						model: "anthropic/claude-sonnet-4.6",
						cwd: "/workspace/project",
						workspaceRoot: "/workspace/project",
					})),
					readMessages,
					restore,
					start,
				},
				{ sessionIds: [sourceSessionId] },
			),
			streamIndices: new Map(),
			wsClients: new Set(),
			pendingQuestions: new Map(),
		} as unknown as SidecarContext;

		const pendingDecision = createDesktopMistakeLimitPrompt(
			ctx,
			() => sourceSessionId,
		)({
			iteration: 5,
			consecutiveMistakes: 6,
			maxConsecutiveMistakes: 6,
			reason: "tool_execution_failed",
		});
		expect(ctx.pendingQuestions.size).toBe(1);
		await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId: sourceSessionId,
			config: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
			},
		});

		await expect(pendingDecision).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(restore).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ initialMessages: sourceMessages }),
		);
	});

	it("rejects an edit fork while the source session is running", async () => {
		const restore = vi.fn();
		const sourceSessionId = "busy-source-session";
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {},
						messages: [{ role: "user", content: "prompt" }],
						promptsInQueue: [],
						busy: true,
						startedAt: Date.now(),
						status: "running",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext({ restore }, { sessionIds: [sourceSessionId] }),
		} as unknown as SidecarContext;

		await expect(
			handleChatSessionCommand(ctx, {
				action: "fork",
				sessionId: sourceSessionId,
				forkBeforeRunCount: 1,
			}),
		).rejects.toThrow("Wait for all turns in this workspace to finish");
		expect(restore).not.toHaveBeenCalled();
	});

	it("rejects an edit fork when the persisted session is still active", async () => {
		const restore = vi.fn();
		const sourceSessionId = "persisted-running-session";
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: {},
						messages: [{ role: "user", content: "prompt" }],
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						status: "running",
					})),
					restore,
				},
				{ sessionIds: [sourceSessionId] },
			),
		} as unknown as SidecarContext;

		await expect(
			handleChatSessionCommand(ctx, {
				action: "fork",
				sessionId: sourceSessionId,
				forkBeforeRunCount: 1,
			}),
		).rejects.toThrow("Wait for all turns in this workspace to finish");
		expect(restore).not.toHaveBeenCalled();
		expect(ctx.restoringWorkspacePaths.size).toBe(0);
	});

	it("rejects an edit fork while a sibling session in the workspace is running", async () => {
		const sourceSessionId = "idle-source-session";
		const siblingSessionId = "busy-sibling-session";
		const restore = vi.fn();
		const ctx = {
			liveSessions: new Map([
				[
					sourceSessionId,
					{
						config: { cwd: "/workspace/project" },
						messages: [{ role: "user", content: "prompt" }],
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
				[
					siblingSessionId,
					{
						config: { workspaceRoot: "/workspace/project/." },
						messages: [],
						promptsInQueue: [],
						busy: true,
						startedAt: Date.now(),
						status: "running",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext(
				{
					get: vi.fn(async () => ({
						sessionId: sourceSessionId,
						status: "completed",
						cwd: "/workspace/project",
						workspaceRoot: "/workspace/project",
					})),
					restore,
				},
				{ sessionIds: [sourceSessionId, siblingSessionId] },
			),
		} as unknown as SidecarContext;

		await expect(
			handleChatSessionCommand(ctx, {
				action: "fork",
				sessionId: sourceSessionId,
				forkBeforeRunCount: 1,
			}),
		).rejects.toThrow("Wait for all turns in this workspace to finish");
		expect(restore).not.toHaveBeenCalled();
		expect(ctx.restoringWorkspacePaths.size).toBe(0);
	});

	it("allows a workspace restore after a queued turn completes through the event stream", async () => {
		const sessionId = `queued-turn-session-${Date.now()}`;
		const dataDir = mkdtempSync(join(tmpdir(), "cline-queued-restore-"));
		const originalDataDir = process.env.CLINE_SESSION_DATA_DIR;
		process.env.CLINE_SESSION_DATA_DIR = dataDir;
		try {
			const restore = vi.fn(async () => ({
				sessionId,
				messages: [{ role: "user", content: "first prompt" }],
				checkpoint: { ref: "first", createdAt: 1, runCount: 1 },
			}));
			const ctx = {
				liveSessions: new Map([
					[
						sessionId,
						{
							config: { cwd: "/workspace/project" },
							messages: [{ role: "user", content: "first prompt" }],
							promptsInQueue: [],
							// A drained queued turn is running: no send() RPC owns
							// this turn's busy flag, only the event stream does.
							busy: true,
							startedAt: Date.now(),
							status: "running",
						},
					],
				]),
				restoringWorkspacePaths: new Set(),
				streamIndices: new Map(),
				wsClients: new Set(),
				...localRuntimeContext({
					restore,
					get: vi.fn(async () => ({
						sessionId,
					})),
				}),
			} as unknown as SidecarContext;
			const restoreRequest = {
				action: "restore_checkpoint" as const,
				sessionId,
				checkpointRunCount: 1,
				config: {
					cwd: "/workspace/project",
					provider: "cline",
					model: "test-model",
				},
			};

			// While the queued turn is still running the workspace stays locked.
			await expect(
				handleChatSessionCommand(ctx, restoreRequest),
			).rejects.toThrow("Wait for all turns in this workspace to finish");
			expect(restore).not.toHaveBeenCalled();

			// The queued turn settles through the event stream: the runtime
			// host reports the session back at idle (there is no send() RPC
			// response to clear the busy flag for event-settled turns).
			handleCoreSessionEvent(ctx, {
				type: "status",
				payload: { sessionId, status: "idle" },
			});
			expect(ctx.liveSessions.get(sessionId)).toMatchObject({
				busy: false,
				status: "idle",
			});

			await expect(
				handleChatSessionCommand(ctx, restoreRequest),
			).resolves.toMatchObject({ sessionId });
			expect(restore).toHaveBeenCalledTimes(1);
		} finally {
			if (originalDataDir === undefined) {
				delete process.env.CLINE_SESSION_DATA_DIR;
			} else {
				process.env.CLINE_SESSION_DATA_DIR = originalDataDir;
			}
			rmSync(dataDir, { force: true, recursive: true });
		}
	});

	it("blocks sends from sibling sessions while their workspace is restored", async () => {
		const send = vi.fn();
		const sessionId = "workspace-sibling-session";
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{
						config: { workspaceRoot: "/workspace/project/." },
						messages: [{ role: "user", content: "prompt" }],
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(["/workspace/project"]),
			...localRuntimeContext({ send }, { sessionIds: [sessionId] }),
		} as unknown as SidecarContext;

		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "race",
			}),
		).rejects.toThrow(
			"Cannot send a prompt while the session workspace is being restored",
		);
		expect(send).not.toHaveBeenCalled();
	});
});

describe("first-send connection updates", () => {
	const baseConfig = {
		provider: "cline",
		model: "anthropic/claude-sonnet-4.6",
		thinking: true,
		reasoningEffort: "high",
	};

	function createContext(options?: {
		attachedViaHub?: boolean;
		config?: Record<string, unknown>;
		/** A real viewer map holding this session's viewer, or only another session's; omitted, the hand-built context has no map. */
		pluginUiViews?: "viewed" | "unviewed";
	}) {
		const updateSessionConnection = vi.fn(async () => undefined);
		const pluginUiInvoke = vi.fn(async (_input?: unknown) => ({
			outcome: "ok",
		}));
		const send = vi.fn(async (_input?: unknown) => ({
			text: "done",
			finishReason: "completed",
			messages: [],
		}));
		const readMessages = vi.fn(async () => [
			{ role: "user", content: "first prompt" },
			{ role: "assistant", content: "first response" },
		]);
		const readSessionCompactionState = vi.fn(async () => undefined);
		const stop = vi.fn(async () => undefined);
		const sessionId = "session-connection-test";
		const start = vi.fn(async (_input?: unknown) => ({ sessionId }));
		const get = vi.fn(async () => ({ sessionId, status: "idle" }));
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{
						config: options?.config ?? baseConfig,
						messages: [],
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
						attachedViaHub: options?.attachedViaHub ?? false,
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			streamIndices: new Map(),
			wsClients: new Set(),
			...(options?.pluginUiViews
				? {
						pluginUiViews: new Map([
							[
								options.pluginUiViews === "viewed"
									? sessionId
									: "another-session",
								{
									environmentId: "local",
									sockets: new Set([{ send: vi.fn() }]),
								},
							],
						]),
					}
				: {}),
			...localRuntimeContext(
				{
					get,
					readMessages,
					readSessionCompactionState,
					send,
					start,
					stop,
					updateSessionConnection,
					pendingPrompts: {
						list: vi.fn(async () => []),
					},
					pluginUi: { invoke: pluginUiInvoke },
				},
				{ sessionIds: [sessionId] },
			),
		} as unknown as SidecarContext;
		return {
			ctx,
			pluginUiInvoke,
			readMessages,
			readSessionCompactionState,
			send,
			sessionId,
			start,
			stop,
			updateSessionConnection,
		};
	}

	it("blocks handoff while a local prompt is still being prepared", async () => {
		enableCloudHandoffGates();
		const { ctx, sessionId, send } = createContext({
			config: { ...baseConfig, cwd: "/workspace/project/child" },
		});
		const prepared = Promise.withResolvers<{ submitPrompt: string }>();
		pluginCommandReplies.set("/custom", prepared.promise);
		runPluginSlashCommandMock.mockClear();
		try {
			const result = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "/custom",
			});
			await vi.waitFor(() =>
				expect(runPluginSlashCommandMock).toHaveBeenCalledOnce(),
			);
			await expect(
				handleChatSessionCommand(ctx, {
					action: "handoff",
					operation: "prepare",
					sessionId,
				}),
			).rejects.toThrow(
				"Wait for the current send to finish before using /cloud.",
			);
			prepared.resolve({ submitPrompt: "expanded prompt" });
			await result;
			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ sessionId, prompt: "expanded prompt" }),
			);
		} finally {
			prepared.resolve({ submitPrompt: "expanded prompt" });
			pluginCommandReplies.delete("/custom");
		}
	});

	it("skips an identical update for a locally-created session", async () => {
		const { ctx, send, sessionId, updateSessionConnection } = createContext();

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "hello",
			config: { ...baseConfig },
		});

		expect(updateSessionConnection).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("allows an image-only user turn", async () => {
		const { ctx, send, sessionId } = createContext();

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "",
			attachments: {
				userImages: ["data:image/png;base64,aGVsbG8="],
				userFiles: [],
			},
		});

		expect(send).toHaveBeenCalledWith({
			sessionId,
			prompt: "",
			delivery: undefined,
			userImages: ["data:image/png;base64,aGVsbG8="],
		});
	});

	it.each([
		undefined,
		"queue",
	] as const)("forwards file attachments for %s delivery", async (delivery) => {
		const { ctx, send, sessionId } = createContext();
		const previousSessionDataDir = process.env.CLINE_SESSION_DATA_DIR;
		const testSessionDataDir = join(
			tmpdir(),
			`cline-desktop-attachments-${Date.now()}-${delivery ?? "immediate"}`,
		);
		let sentFileContent: string | undefined;
		send.mockImplementation(async (input?: unknown) => {
			const files = (input as { userFiles?: string[] } | undefined)?.userFiles;
			if (files?.[0]) {
				sentFileContent = readFileSync(files[0], "utf8");
			}
			return { text: "done", finishReason: "completed", messages: [] };
		});

		try {
			process.env.CLINE_SESSION_DATA_DIR = testSessionDataDir;
			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "",
				delivery,
				attachments: {
					userFiles: [{ name: "notes.txt", content: "hello" }],
				},
			});

			const input = send.mock.calls[0]?.[0] as
				| { userFiles?: string[] }
				| undefined;
			expect(send).toHaveBeenCalledWith({
				sessionId,
				prompt: "",
				delivery,
				userImages: undefined,
				userFiles: [expect.stringMatching(/notes\.txt$/)],
			});
			expect(sentFileContent).toBe("hello");
			if (delivery === "queue") {
				// Queued attachments stay on disk until the prompt is consumed.
				expect(existsSync(input?.userFiles?.[0] ?? "")).toBe(true);
			} else {
				// Immediate turns delete the materialized file once the send resolves.
				expect(existsSync(input?.userFiles?.[0] ?? "")).toBe(false);
			}
		} finally {
			if (previousSessionDataDir === undefined) {
				delete process.env.CLINE_SESSION_DATA_DIR;
			} else {
				process.env.CLINE_SESSION_DATA_DIR = previousSessionDataDir;
			}
			rmSync(testSessionDataDir, { recursive: true, force: true });
		}
	});

	it("deletes materialized attachments when a queued prompt is removed", async () => {
		const { ctx, send, sessionId } = createContext();
		const previousSessionDataDir = process.env.CLINE_SESSION_DATA_DIR;
		const testSessionDataDir = join(
			tmpdir(),
			`cline-desktop-attachments-remove-${Date.now()}`,
		);

		try {
			process.env.CLINE_SESSION_DATA_DIR = testSessionDataDir;
			const queue: Array<{
				id: string;
				prompt: string;
				delivery: "queue";
				attachmentCount: number;
				userFiles?: string[];
			}> = [];
			const manager = localSessionManager(ctx) as unknown as {
				send: typeof send;
				pendingPrompts: {
					list: (input: unknown) => Promise<unknown[]>;
					delete: (input: {
						sessionId: string;
						promptId: string;
					}) => Promise<unknown>;
				};
			};
			manager.send = vi.fn(async (input?: unknown) => {
				const { prompt, userFiles } = input as {
					prompt: string;
					userFiles?: string[];
				};
				queue.push({
					id: "pending_1",
					prompt,
					delivery: "queue",
					attachmentCount: userFiles?.length ?? 0,
					userFiles,
				});
				return undefined;
			}) as unknown as typeof send;
			manager.pendingPrompts = {
				list: vi.fn(async () => [...queue]),
				delete: vi.fn(async ({ promptId }) => {
					const index = queue.findIndex((entry) => entry.id === promptId);
					const [removed] = index >= 0 ? queue.splice(index, 1) : [];
					return {
						sessionId,
						prompts: [...queue],
						prompt: removed,
						removed: index >= 0,
					};
				}),
			};

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "queued with file",
				delivery: "queue",
				attachments: {
					userFiles: [{ name: "notes.txt", content: "hello" }],
				},
			});
			const filePath = queue[0]?.userFiles?.[0] ?? "";
			expect(existsSync(filePath)).toBe(true);
			expect(
				ctx.liveSessions
					.get(sessionId)
					?.queuedAttachmentFiles?.get("pending_1"),
			).toEqual([filePath]);

			await handleChatSessionCommand(ctx, {
				action: "remove_pending_prompt",
				sessionId,
				promptId: "pending_1",
			});
			expect(existsSync(filePath)).toBe(false);
			expect(
				ctx.liveSessions.get(sessionId)?.queuedAttachmentFiles?.size ?? 0,
			).toBe(0);
		} finally {
			if (previousSessionDataDir === undefined) {
				delete process.env.CLINE_SESSION_DATA_DIR;
			} else {
				process.env.CLINE_SESSION_DATA_DIR = previousSessionDataDir;
			}
			rmSync(testSessionDataDir, { recursive: true, force: true });
		}
	});

	it("deletes tracked attachments when a session is reset", async () => {
		const { ctx, sessionId } = createContext();
		const previousSessionDataDir = process.env.CLINE_SESSION_DATA_DIR;
		const testSessionDataDir = join(
			tmpdir(),
			`cline-desktop-attachments-reset-${Date.now()}`,
		);

		try {
			process.env.CLINE_SESSION_DATA_DIR = testSessionDataDir;
			const [queuedFile] = materializeUserFiles(sessionId, [
				{ name: "queued.txt", content: "q" },
			]) as string[];
			const [consumedFile] = materializeUserFiles(sessionId, [
				{ name: "consumed.txt", content: "c" },
			]) as string[];
			const session = ctx.liveSessions.get(sessionId);
			if (!session) throw new Error("missing session");
			session.queuedAttachmentFiles = new Map([["pending_1", [queuedFile]]]);
			session.consumedAttachmentFiles = new Map([
				["pending_2", [consumedFile]],
			]);

			await handleChatSessionCommand(ctx, {
				action: "reset",
				sessionId,
			});

			expect(existsSync(queuedFile)).toBe(false);
			expect(existsSync(consumedFile)).toBe(false);
			expect(ctx.liveSessions.has(sessionId)).toBe(false);
		} finally {
			if (previousSessionDataDir === undefined) {
				delete process.env.CLINE_SESSION_DATA_DIR;
			} else {
				process.env.CLINE_SESSION_DATA_DIR = previousSessionDataDir;
			}
			rmSync(testSessionDataDir, { recursive: true, force: true });
		}
	});

	it("preserves tracked attachments across re-attach", async () => {
		const { ctx, sessionId } = createContext();
		const previousSessionDataDir = process.env.CLINE_SESSION_DATA_DIR;
		const testSessionDataDir = join(
			tmpdir(),
			`cline-desktop-attachments-attach-${Date.now()}`,
		);

		try {
			process.env.CLINE_SESSION_DATA_DIR = testSessionDataDir;
			const [queuedFile] = materializeUserFiles(sessionId, [
				{ name: "queued.txt", content: "q" },
			]) as string[];
			const session = ctx.liveSessions.get(sessionId);
			if (!session) throw new Error("missing session");
			const queuedMap = new Map([["pending_1", [queuedFile]]]);
			session.queuedAttachmentFiles = queuedMap;
			(localSessionManager(ctx) as { get?: unknown }).get = vi.fn(async () => ({
				status: "idle",
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				cwd: "/workspace",
				workspaceRoot: "/workspace",
			}));

			await handleChatSessionCommand(ctx, {
				action: "attach",
				sessionId,
			});

			expect(existsSync(queuedFile)).toBe(true);
			expect(
				ctx.liveSessions
					.get(sessionId)
					?.queuedAttachmentFiles?.get("pending_1"),
			).toEqual([queuedFile]);
		} finally {
			if (previousSessionDataDir === undefined) {
				delete process.env.CLINE_SESSION_DATA_DIR;
			} else {
				process.env.CLINE_SESSION_DATA_DIR = previousSessionDataDir;
			}
			rmSync(testSessionDataDir, { recursive: true, force: true });
		}
	});

	it("updates a changed connection before sending", async () => {
		const { ctx, send, sessionId, updateSessionConnection } = createContext({
			config: { ...baseConfig, reasoningEffort: "low" },
		});

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "hello",
			config: { ...baseConfig },
		});

		expect(updateSessionConnection).toHaveBeenCalledTimes(1);
		expect(updateSessionConnection.mock.invocationCallOrder[0]).toBeLessThan(
			send.mock.invocationCallOrder[0] ?? 0,
		);
	});

	it("rebuilds the same session with its transcript before a provider switch", async () => {
		const {
			ctx,
			readMessages,
			send,
			sessionId,
			start,
			stop,
			updateSessionConnection,
		} = createContext();

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "continue with Codex",
			config: {
				...baseConfig,
				provider: "openai-codex",
				model: "gpt-5.3-codex",
			},
		});

		expect(readMessages).toHaveBeenCalledWith(sessionId);
		expect(stop).toHaveBeenCalledWith(sessionId);
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({
					providerId: "openai-codex",
					modelId: "gpt-5.3-codex",
					sessionId,
				}),
				initialMessages: [
					{ role: "user", content: "first prompt" },
					{ role: "assistant", content: "first response" },
				],
			}),
		);
		expect(updateSessionConnection).toHaveBeenCalledWith(sessionId, {
			providerId: "openai-codex",
			modelId: "gpt-5.3-codex",
			thinking: true,
			reasoningEffort: "high",
			thinkingBudgetTokens: null,
		});
		expect(start.mock.invocationCallOrder[0]).toBeLessThan(
			send.mock.invocationCallOrder[0] ?? 0,
		);
	});

	it("blocks a concurrent send throughout provider-switch preparation", async () => {
		let resolveMessages:
			| ((messages: Array<{ role: string; content: string }>) => void)
			| undefined;
		const messages = new Promise<Array<{ role: string; content: string }>>(
			(resolve) => {
				resolveMessages = resolve;
			},
		);
		const { ctx, readMessages, sessionId } = createContext();
		readMessages.mockImplementationOnce(async () => await messages);

		const switching = handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "continue with Codex",
			config: {
				...baseConfig,
				provider: "openai-codex",
				model: "gpt-5.3-codex",
			},
		});
		await vi.waitFor(() => expect(readMessages).toHaveBeenCalledOnce());

		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "racing prompt",
				config: { ...baseConfig },
			}),
		).rejects.toThrow("A provider switch is already in progress");

		resolveMessages?.([
			{ role: "user", content: "first prompt" },
			{ role: "assistant", content: "first response" },
		]);
		await switching;
	});

	it.each([
		"queue",
		"steer",
	] as const)("locks provider-switch preparation for explicit %s delivery", async (delivery) => {
		let resolveMessages:
			| ((messages: Array<{ role: string; content: string }>) => void)
			| undefined;
		const messages = new Promise<Array<{ role: string; content: string }>>(
			(resolve) => {
				resolveMessages = resolve;
			},
		);
		const { ctx, readMessages, sessionId } = createContext();
		readMessages.mockImplementationOnce(async () => await messages);

		const switching = handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "queue this for Codex",
			delivery,
			config: {
				...baseConfig,
				provider: "openai-codex",
				model: "gpt-5.3-codex",
			},
		});
		await vi.waitFor(() => expect(readMessages).toHaveBeenCalledOnce());

		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "racing prompt",
				config: { ...baseConfig },
			}),
		).rejects.toThrow("A provider switch is already in progress");

		resolveMessages?.([
			{ role: "user", content: "first prompt" },
			{ role: "assistant", content: "first response" },
		]);
		await switching;
	});

	it("re-attaches a viewed session's tray after a provider switch rebuilds it", async () => {
		const { ctx, pluginUiInvoke, sessionId, start } = createContext({
			pluginUiViews: "viewed",
		});

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "continue with Codex",
			config: {
				...baseConfig,
				provider: "openai-codex",
				model: "gpt-5.3-codex",
			},
		});

		expect(start.mock.calls[0]?.[0]).toMatchObject({
			uiSlots: ["composer.suggestions"],
		});
		await vi.waitFor(() => expect(pluginUiInvoke).toHaveBeenCalledOnce());
		expect(pluginUiInvoke).toHaveBeenCalledWith({
			sessionId,
			slot: "composer.suggestions",
			action: { verb: "attach", surface: "desktop" },
		});
	});

	it("re-attaches a viewed session's tray after a failed provider switch rolls back", async () => {
		const { ctx, pluginUiInvoke, sessionId, start } = createContext({
			pluginUiViews: "viewed",
		});
		const previousKanbanDataDir = process.env.CLINE_KANBAN_DATA_DIR;
		const testKanbanDataDir = mkdtempSync(
			join(tmpdir(), "cline-provider-rollback-tray-"),
		);
		process.env.CLINE_KANBAN_DATA_DIR = testKanbanDataDir;
		start
			.mockRejectedValueOnce(new Error("Codex bootstrap failed"))
			.mockResolvedValueOnce({ sessionId });

		try {
			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Codex",
				config: {
					...baseConfig,
					provider: "openai-codex",
					model: "gpt-5.3-codex",
				},
			});

			expect(start).toHaveBeenCalledTimes(2);
			await vi.waitFor(() => expect(pluginUiInvoke).toHaveBeenCalledOnce());
			expect(pluginUiInvoke.mock.invocationCallOrder[0]).toBeGreaterThan(
				start.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY,
			);
		} finally {
			if (previousKanbanDataDir === undefined) {
				delete process.env.CLINE_KANBAN_DATA_DIR;
			} else {
				process.env.CLINE_KANBAN_DATA_DIR = previousKanbanDataDir;
			}
			rmSync(testKanbanDataDir, { recursive: true, force: true });
		}
	});

	it("restores the previous provider runtime when replacement startup fails", async () => {
		const { ctx, send, sessionId, start, stop } = createContext();
		const previousKanbanDataDir = process.env.CLINE_KANBAN_DATA_DIR;
		const testKanbanDataDir = join(
			tmpdir(),
			`cline-provider-rollback-${process.pid}`,
		);
		process.env.CLINE_KANBAN_DATA_DIR = testKanbanDataDir;
		start
			.mockRejectedValueOnce(new Error("Codex bootstrap failed"))
			.mockResolvedValueOnce({ sessionId });

		try {
			const result = (await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Codex",
				config: {
					...baseConfig,
					provider: "openai-codex",
					model: "gpt-5.3-codex",
				},
			})) as { result?: { finishReason?: string; text?: string } };

			expect(stop).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledTimes(2);
			expect(start.mock.calls[1]?.[0]).toEqual(
				expect.objectContaining({
					config: expect.objectContaining({
						providerId: "cline",
						modelId: "anthropic/claude-sonnet-4.6",
						sessionId,
					}),
				}),
			);
			expect(send).not.toHaveBeenCalled();
			expect(result.result).toEqual({
				finishReason: "error",
				text: "Codex bootstrap failed",
			});

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Cline",
				config: { ...baseConfig },
			});
			expect(send).toHaveBeenCalledOnce();
		} finally {
			if (previousKanbanDataDir === undefined) {
				delete process.env.CLINE_KANBAN_DATA_DIR;
			} else {
				process.env.CLINE_KANBAN_DATA_DIR = previousKanbanDataDir;
			}
			rmSync(testKanbanDataDir, { recursive: true, force: true });
		}
	});

	it("restores the previous provider when replacement label sync fails", async () => {
		const { ctx, send, sessionId, start, stop, updateSessionConnection } =
			createContext();
		const previousKanbanDataDir = process.env.CLINE_KANBAN_DATA_DIR;
		const testKanbanDataDir = join(
			tmpdir(),
			`cline-provider-label-rollback-${process.pid}`,
		);
		process.env.CLINE_KANBAN_DATA_DIR = testKanbanDataDir;
		try {
			updateSessionConnection
				.mockRejectedValueOnce(new Error("manifest write failed"))
				.mockResolvedValueOnce(undefined);

			const result = (await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Codex",
				config: {
					...baseConfig,
					provider: "openai-codex",
					model: "gpt-5.3-codex",
				},
			})) as { result?: { finishReason?: string; text?: string } };

			expect(stop).toHaveBeenCalledTimes(2);
			expect(start).toHaveBeenCalledTimes(2);
			expect(start.mock.calls[1]?.[0]).toEqual(
				expect.objectContaining({
					config: expect.objectContaining({
						providerId: "cline",
						modelId: "anthropic/claude-sonnet-4.6",
						sessionId,
					}),
				}),
			);
			expect(updateSessionConnection).toHaveBeenNthCalledWith(2, sessionId, {
				providerId: "cline",
				modelId: "anthropic/claude-sonnet-4.6",
				thinking: true,
				reasoningEffort: "high",
				thinkingBudgetTokens: null,
			});
			expect(send).not.toHaveBeenCalled();
			expect(result.result).toEqual({
				finishReason: "error",
				text: "manifest write failed",
			});
			expect(ctx.liveSessions.get(sessionId)?.config).toEqual(baseConfig);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Cline",
				config: { ...baseConfig },
			});
			expect(send).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledTimes(2);
		} finally {
			if (previousKanbanDataDir === undefined) {
				delete process.env.CLINE_KANBAN_DATA_DIR;
			} else {
				process.env.CLINE_KANBAN_DATA_DIR = previousKanbanDataDir;
			}
			rmSync(testKanbanDataDir, { recursive: true, force: true });
		}
	});

	it("refreshes hub-attached sessions even when the cached config matches", async () => {
		const { ctx, sessionId, updateSessionConnection } = createContext({
			attachedViaHub: true,
		});

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "hello",
			config: { ...baseConfig },
		});

		expect(updateSessionConnection).toHaveBeenCalledTimes(1);
		expect(ctx.liveSessions.get(sessionId)?.attachedViaHub).toBe(false);
	});

	describe("after the installed plugins change", () => {
		function markPluginsStale(ctx: SidecarContext, sessionId: string) {
			const session = ctx.liveSessions.get(sessionId);
			if (!session) throw new Error("missing session");
			session.pluginsStale = true;
			return session;
		}

		function hubCommands(ctx: SidecarContext) {
			return ctx.runtimeBindings.get("local")?.hubClient
				.command as unknown as ReturnType<typeof vi.fn>;
		}

		it("restarts the chat with the tray before its next prompt, once", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const session = markPluginsStale(ctx, sessionId);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});

			expect(stop).toHaveBeenCalledOnce();
			expect(stop).toHaveBeenCalledWith(sessionId);
			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.calls[0]?.[0]).toMatchObject({
				config: {
					providerId: "cline",
					modelId: "anthropic/claude-sonnet-4.6",
					sessionId,
				},
				initialMessages: [
					{ role: "user", content: "first prompt" },
					{ role: "assistant", content: "first response" },
				],
				uiSlots: ["composer.suggestions"],
			});
			expect(start.mock.invocationCallOrder[0]).toBeLessThan(
				send.mock.invocationCallOrder[0] ?? 0,
			);
			expect(session.pluginsStale).toBe(false);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "and again",
			});
			expect(start).toHaveBeenCalledOnce();
			expect(send).toHaveBeenCalledTimes(2);
		});

		it("restarts once when the same send switches provider", async () => {
			const { ctx, sessionId, start } = createContext();
			const session = markPluginsStale(ctx, sessionId);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "continue with Codex",
				config: {
					...baseConfig,
					provider: "openai-codex",
					model: "gpt-5.3-codex",
				},
			});

			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.calls[0]?.[0]).toMatchObject({
				config: { providerId: "openai-codex", sessionId },
			});
			expect(session.pluginsStale).toBe(false);
		});

		it.each([
			"queue",
			"steer",
		] as const)("keeps the chat running through an explicit %s send", async (delivery) => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const session = markPluginsStale(ctx, sessionId);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "follow-up",
				delivery,
			});

			expect(send).toHaveBeenCalledOnce();
			expect(stop).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
			expect(session.pluginsStale).toBe(true);
		});

		it("keeps the chat running while a turn is in flight", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const session = markPluginsStale(ctx, sessionId);
			session.busy = true;

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "follow-up",
			});

			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ delivery: "queue" }),
			);
			expect(stop).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
			expect(session.pluginsStale).toBe(true);
		});

		it("queues a follow-up sent while the chat restarts into the restarted chat", async () => {
			let resolveMessages:
				| ((messages: Array<{ role: string; content: string }>) => void)
				| undefined;
			const messages = new Promise<Array<{ role: string; content: string }>>(
				(resolve) => {
					resolveMessages = resolve;
				},
			);
			const { ctx, readMessages, send, sessionId, start } = createContext();
			markPluginsStale(ctx, sessionId);
			readMessages.mockImplementationOnce(async () => await messages);

			const restarting = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			await vi.waitFor(() => expect(readMessages).toHaveBeenCalledOnce());
			const followUp = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "and also this",
				delivery: "queue",
			});

			resolveMessages?.([
				{ role: "user", content: "first prompt" },
				{ role: "assistant", content: "first response" },
			]);
			await restarting;
			await expect(followUp).resolves.toMatchObject({ queued: true });
			const queuedCall = send.mock.calls.findIndex(
				([input]) =>
					(input as { delivery?: string } | undefined)?.delivery === "queue",
			);
			expect(queuedCall).toBeGreaterThanOrEqual(0);
			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.invocationCallOrder[0]).toBeLessThan(
				send.mock.invocationCallOrder[queuedCall] ?? 0,
			);
		});

		it("keeps the restart pending when it fails, and retries it on the next send", async () => {
			const { ctx, readMessages, send, sessionId, start, stop } =
				createContext();
			const session = markPluginsStale(ctx, sessionId);
			readMessages.mockRejectedValueOnce(new Error("read failed"));

			await expect(
				handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "hello",
				}),
			).resolves.toMatchObject({
				result: { finishReason: "error", text: "read failed" },
			});
			expect(stop).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
			expect(send).not.toHaveBeenCalled();
			expect(session.pluginsStale).toBe(true);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello again",
			});
			expect(stop).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.invocationCallOrder[0]).toBeLessThan(
				send.mock.invocationCallOrder[0] ?? 0,
			);
			expect(session.pluginsStale).toBe(false);
		});

		it("keeps the restart pending when the Hub joined it to a run already in flight", async () => {
			const { ctx, send, sessionId, start } = createContext();
			const session = markPluginsStale(ctx, sessionId);
			start.mockResolvedValueOnce({ sessionId, reattached: true } as never);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			expect(start).toHaveBeenCalledOnce();
			expect(send).toHaveBeenCalledOnce();
			expect(session.pluginsStale).toBe(true);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello again",
			});
			expect(start).toHaveBeenCalledTimes(2);
			expect(session.pluginsStale).toBe(false);
		});

		it("keeps the restart pending when the restart and its rollback both fail", async () => {
			const { ctx, sessionId, start } = createContext();
			const session = markPluginsStale(ctx, sessionId);
			start
				.mockRejectedValueOnce(new Error("start failed"))
				.mockRejectedValueOnce(new Error("rollback failed"));

			await expect(
				handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "hello",
				}),
			).resolves.toMatchObject({ result: { finishReason: "error" } });
			expect(start).toHaveBeenCalledTimes(2);
			expect(session.pluginsStale).toBe(true);
		});

		it.each([
			{
				phase: "while the restarted chat starts",
				enableDuringRestart: (
					context: ReturnType<typeof createContext>,
					enablePlugin: () => void,
				) =>
					context.start.mockImplementationOnce(async () => {
						enablePlugin();
						return { sessionId: context.sessionId };
					}),
			},
			{
				phase: "after the restarted chat started",
				enableDuringRestart: (
					context: ReturnType<typeof createContext>,
					enablePlugin: () => void,
				) =>
					context.updateSessionConnection.mockImplementationOnce(async () => {
						enablePlugin();
						return undefined;
					}),
			},
		])("keeps a plugin enabled $phase pending for the next send", async ({
			enableDuringRestart,
		}) => {
			const context = createContext();
			const { ctx, send, sessionId, start, stop } = context;
			const session = markPluginsStale(ctx, sessionId);
			enableDuringRestart(context, () => markPluginsStale(ctx, sessionId));

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			expect(start).toHaveBeenCalledOnce();
			expect(session.pluginsStale).toBe(true);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "and again",
			});
			expect(stop).toHaveBeenCalledTimes(2);
			expect(start).toHaveBeenCalledTimes(2);
			expect(start.mock.invocationCallOrder[1]).toBeLessThan(
				send.mock.invocationCallOrder[1] ?? 0,
			);
			expect(session.pluginsStale).toBe(false);
		});

		it("keeps a chat with queued prompts on its old plugins until they drain", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const session = markPluginsStale(ctx, sessionId);
			hubCommands(ctx).mockResolvedValueOnce({
				ok: true,
				payload: {
					sessionId,
					prompts: [
						{
							id: "q1",
							prompt: "queued follow-up",
							delivery: "queue",
							attachmentCount: 0,
						},
					],
				},
			});

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			expect(hubCommands(ctx)).toHaveBeenCalledWith("session.pending_prompts", {
				sessionId,
			});
			expect(stop).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
			expect(send).toHaveBeenCalledOnce();
			expect(send.mock.calls[0]?.[0]).toMatchObject({ prompt: "hello" });
			expect(
				(send.mock.calls[0]?.[0] as { delivery?: string }).delivery,
			).toBeUndefined();
			expect(session.pluginsStale).toBe(true);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "and again",
			});
			expect(stop).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.invocationCallOrder[0]).toBeLessThan(
				send.mock.invocationCallOrder[1] ?? 0,
			);
			expect(session.pluginsStale).toBe(false);
		});

		it.each([
			{
				failure: "the Hub cannot be reached",
				answerQueueListing: (commands: ReturnType<typeof vi.fn>) =>
					commands.mockRejectedValueOnce(new Error("hub busy")),
			},
			{
				failure: "the Hub replies with an error",
				answerQueueListing: (commands: ReturnType<typeof vi.fn>) =>
					commands.mockResolvedValueOnce({
						ok: false,
						error: {
							code: "pending_prompts_unavailable",
							message: "Pending prompt service is not available.",
						},
					}),
			},
		])("keeps the chat on its old plugins when $failure instead of listing its queue", async ({
			answerQueueListing,
		}) => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const session = markPluginsStale(ctx, sessionId);
			answerQueueListing(hubCommands(ctx));

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			expect(stop).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
			expect(send).toHaveBeenCalledOnce();
			expect(session.pluginsStale).toBe(true);
		});

		describe("while a slash command expands", () => {
			function holdPluginCommand(
				prompt: string,
			): (reply: { reply?: string; submitPrompt?: string }) => void {
				const held = Promise.withResolvers<{
					reply?: string;
					submitPrompt?: string;
				}>();
				pluginCommandReplies.set(prompt, held.promise);
				return held.resolve;
			}

			const settleMacrotask = () =>
				new Promise<void>((resolve) => setImmediate(resolve));

			const sentPrompts = (send: ReturnType<typeof vi.fn>) =>
				send.mock.calls.map(([input]) => {
					const { prompt, delivery } = input as {
						prompt: string;
						delivery?: string;
					};
					return delivery ? `${delivery}:${prompt}` : prompt;
				});

			beforeEach(() => {
				runPluginSlashCommandMock.mockClear();
			});

			afterEach(() => {
				pluginCommandReplies.clear();
			});

			it("sends a queued command whose expansion outlasts another send's restart to the restarted chat", async () => {
				const { ctx, readMessages, send, sessionId, start, stop } =
					createContext();
				markPluginsStale(ctx, sessionId);
				const resolveQueued = holdPluginCommand("/queued");
				const resolveRestarting = holdPluginCommand("/restarting");
				const messages =
					Promise.withResolvers<Array<{ role: string; content: string }>>();
				readMessages.mockImplementationOnce(async () => await messages.promise);

				const queued = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "/queued",
					delivery: "queue",
				});
				await vi.waitFor(() =>
					expect(runPluginSlashCommandMock).toHaveBeenCalledTimes(1),
				);
				const restarting = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "/restarting",
				});
				await vi.waitFor(() =>
					expect(runPluginSlashCommandMock).toHaveBeenCalledTimes(2),
				);
				resolveRestarting({ submitPrompt: "RESTARTING" });
				await vi.waitFor(() => expect(readMessages).toHaveBeenCalledOnce());
				resolveQueued({ submitPrompt: "QUEUED" });
				await settleMacrotask();
				const sentDuringRestart = sentPrompts(send);
				messages.resolve([
					{ role: "user", content: "first prompt" },
					{ role: "assistant", content: "first response" },
				]);
				await restarting;

				await expect(queued).resolves.toMatchObject({ queued: true });
				expect(sentDuringRestart).toEqual([]);
				expect(stop).toHaveBeenCalledOnce();
				expect(start).toHaveBeenCalledOnce();
				expect(sentPrompts(send)).toEqual(["RESTARTING", "queue:QUEUED"]);
				expect(start.mock.invocationCallOrder[0]).toBeLessThan(
					send.mock.invocationCallOrder[0] ?? 0,
				);
			});

			it("sends a follow-up queued while the restarting send still expands to the restarted chat", async () => {
				const { ctx, send, sessionId, start } = createContext();
				markPluginsStale(ctx, sessionId);
				const resolveFirst = holdPluginCommand("/first");

				const restarting = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "/first",
				});
				await vi.waitFor(() =>
					expect(runPluginSlashCommandMock).toHaveBeenCalledTimes(1),
				);
				const followUp = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "follow-up",
					delivery: "queue",
				});
				await settleMacrotask();
				const sentBeforeRestart = sentPrompts(send);
				resolveFirst({ submitPrompt: "FIRST" });
				await restarting;

				await expect(followUp).resolves.toMatchObject({ queued: true });
				expect(sentBeforeRestart).toEqual([]);
				expect(start).toHaveBeenCalledOnce();
				expect(sentPrompts(send)).toEqual(["FIRST", "queue:follow-up"]);
				expect(start.mock.invocationCallOrder[0]).toBeLessThan(
					send.mock.invocationCallOrder[0] ?? 0,
				);
			});

			it.each([
				{
					name: "a plugin command that submits nothing",
					prompt: "/status",
					arrange: (_ctx: SidecarContext) => {
						pluginCommandReplies.set(
							"/status",
							Promise.resolve({ reply: "ok" }),
						);
					},
				},
				{
					name: "/compact",
					prompt: "/compact",
					arrange: (ctx: SidecarContext) => {
						localSessionManager(ctx).get = vi.fn(async () => ({
							status: "running",
						}));
					},
				},
			])("leaves the restart to the next send after $name", async ({
				prompt,
				arrange,
			}) => {
				const { ctx, send, sessionId, start, stop } = createContext();
				const session = markPluginsStale(ctx, sessionId);
				arrange(ctx);

				await expect(
					handleChatSessionCommand(ctx, { action: "send", sessionId, prompt }),
				).resolves.toMatchObject({ commandHandled: true });
				expect(stop).not.toHaveBeenCalled();
				expect(start).not.toHaveBeenCalled();
				expect(session.pluginsStale).toBe(true);

				await handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "hello",
				});
				expect(stop).toHaveBeenCalledOnce();
				expect(start).toHaveBeenCalledOnce();
				expect(start.mock.invocationCallOrder[0]).toBeLessThan(
					send.mock.invocationCallOrder[0] ?? 0,
				);
			});
		});

		it("still restarts on its next send after the webview attaches it again", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			markPluginsStale(ctx, sessionId);
			localSessionManager(ctx).get = vi.fn(async () => ({
				status: "idle",
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				cwd: "/workspace",
				workspaceRoot: "/workspace",
			}));

			await handleChatSessionCommand(ctx, { action: "attach", sessionId });
			expect(ctx.liveSessions.get(sessionId)?.pluginsStale).toBe(true);
			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});

			expect(stop).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledOnce();
			expect(start.mock.invocationCallOrder[0]).toBeLessThan(
				send.mock.invocationCallOrder[0] ?? 0,
			);
		});

		it("shows the plugins the restarted chat could not load", async () => {
			const { ctx, sessionId, start } = createContext();
			const events = recordEvents(ctx);
			markPluginsStale(ctx, sessionId);
			const failed = {
				name: "next-turn",
				pluginPath: "/plugins/next-turn/index.ts",
				state: "failed",
				lastError: { phase: "load", message: "Plugin import timed out" },
			};
			start.mockResolvedValueOnce({
				sessionId,
				pluginIssues: [
					failed,
					{
						name: "quiet",
						pluginPath: "/plugins/quiet/index.ts",
						state: "disabled",
						reason: "settings",
					},
				],
			} as never);

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});

			const pluginNotices = events("chat_event")
				.filter((payload) => payload.stream === "chat_core_log")
				.map((payload) => JSON.parse(String(payload.chunk)))
				.filter((chunk) => chunk.metadata?.pluginIssue);
			expect(pluginNotices).toEqual([
				expect.objectContaining({
					message:
						'Plugin "next-turn" failed during load: Plugin import timed out (/plugins/next-turn/index.ts). Its tools and hooks are unavailable.',
					metadata: { pluginIssue: failed },
				}),
			]);
		});
	});

	describe("hub loss recovery", () => {
		const missing = (sessionId: string) =>
			Object.assign(new Error(`session not found: ${sessionId}`), {
				code: "command_failed",
			});
		const transportLost = () =>
			Object.assign(new Error("Hub connection closed"), {
				name: "HubTransportError",
			});

		it("rebuilds a session the restarted hub lost during send and ends the turn interrupted", async () => {
			const { ctx, send, sessionId, start, updateSessionConnection } =
				createContext();
			const manifest = vi
				.spyOn(sessionPaths, "readSessionManifest")
				.mockReturnValue({ metadata: {} });
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));

			try {
				const response = (await handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "hello",
					config: { environmentId: "local" },
				})) as { result?: { finishReason?: string; hubInterrupted?: boolean } };

				expect(start).toHaveBeenCalledTimes(1);
				expect(start.mock.calls[0]?.[0]).toMatchObject({
					config: { sessionId },
				});
				expect(response.result).toMatchObject({
					finishReason: "aborted",
					hubInterrupted: true,
				});
			} finally {
				manifest.mockRestore();
			}
		});

		it("declares the tray on a rebuilt session and re-attaches it while a webview views it", async () => {
			const {
				ctx,
				pluginUiInvoke,
				send,
				sessionId,
				start,
				updateSessionConnection,
			} = createContext({ pluginUiViews: "viewed" });
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});

			expect(start.mock.calls[0]?.[0]).toMatchObject({
				uiSlots: ["composer.suggestions"],
			});
			await vi.waitFor(() =>
				expect(pluginUiInvoke).toHaveBeenCalledWith({
					sessionId,
					slot: "composer.suggestions",
					action: { verb: "attach", surface: "desktop" },
				}),
			);
			expect(pluginUiInvoke.mock.invocationCallOrder[0]).toBeGreaterThan(
				start.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
			);
		});

		it("does not attach for a rebuilt session no webview views", async () => {
			const {
				ctx,
				pluginUiInvoke,
				send,
				sessionId,
				start,
				updateSessionConnection,
			} = createContext({ pluginUiViews: "unviewed" });
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));

			await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(start).toHaveBeenCalledTimes(1);
			expect(pluginUiInvoke).not.toHaveBeenCalled();
		});

		it("leaves a session the hub still holds alone and reports the failure", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			send.mockRejectedValueOnce(transportLost());

			const response = (await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			})) as { result?: { finishReason?: string } };

			expect(start).not.toHaveBeenCalled();
			expect(stop).not.toHaveBeenCalled();
			expect(response.result?.finishReason).toBe("error");
		});

		it("does not revive a session the user stops during the reconnect window", async () => {
			const { ctx, send, sessionId, start, updateSessionConnection } =
				createContext();
			send.mockRejectedValueOnce(transportLost());
			updateSessionConnection.mockRejectedValue(transportLost());

			const pending = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			}) as Promise<{ result?: { finishReason?: string } }>;
			await vi.waitFor(() =>
				expect(updateSessionConnection).toHaveBeenCalled(),
			);
			await handleChatSessionCommand(ctx, { action: "stop", sessionId });

			expect((await pending).result?.finishReason).toBe("error");
			expect(start).not.toHaveBeenCalled();
		});

		it("re-queues a queued prompt once the session is rebuilt", async () => {
			const { ctx, send, sessionId, start, updateSessionConnection } =
				createContext();
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));

			const response = (await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
				delivery: "queue",
			})) as { queued?: boolean };

			expect(start).toHaveBeenCalledTimes(1);
			expect(send).toHaveBeenCalledTimes(2);
			expect(send.mock.calls[1]?.[0]).toMatchObject({ delivery: "queue" });
			expect(response.queued).toBe(true);
		});

		it("does not re-queue an accepted prompt when only its reply was lost", async () => {
			const { ctx, send, sessionId, start, stop } = createContext();
			const acceptedPrompts: string[] = [];
			send.mockImplementationOnce(async (input) => {
				acceptedPrompts.push((input as { prompt: string }).prompt);
				throw transportLost();
			});
			const response = await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "execute once",
				delivery: "queue",
			});
			expect(send).toHaveBeenCalledOnce();
			expect(acceptedPrompts).toEqual(["execute once"]);
			expect(start).not.toHaveBeenCalled();
			expect(stop).not.toHaveBeenCalled();
			expect(response).toMatchObject({ result: { finishReason: "error" } });
		});

		it("serializes replacement recovery behind a cancelled rebuild and retains sharing", async () => {
			const { ctx, send, sessionId, start, stop, updateSessionConnection } =
				createContext();
			let finishOld!: (result: { sessionId: string }) => void;
			let finishNew!: (result: { sessionId: string }) => void;
			start
				.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							finishOld = resolve;
						}),
				)
				.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							finishNew = resolve;
						}),
				);
			send
				.mockRejectedValueOnce(missing(sessionId))
				.mockRejectedValueOnce(missing(sessionId))
				.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValue(missing(sessionId));
			const first = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "old turn",
			});
			let replacementSend: Promise<unknown> | undefined;
			let queued: Promise<unknown> | undefined;
			try {
				await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
				await handleChatSessionCommand(ctx, { action: "stop", sessionId });
				const oldSession = ctx.liveSessions.get(sessionId);
				if (!oldSession) throw new Error("Expected stopped session");
				const replacement = {
					...oldSession,
					status: "idle" as const,
					busy: false,
				};
				ctx.liveSessions.set(sessionId, replacement);
				replacementSend = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "replacement turn",
				});
				await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
				await new Promise((resolve) => setTimeout(resolve, 0));
				// The old Hub startup still owns this session ID. Its late
				// registration must finish before another startup can begin.
				expect(start).toHaveBeenCalledOnce();
				expect(updateSessionConnection).toHaveBeenCalledOnce();
				finishOld({ sessionId });
				await expect(first).resolves.toMatchObject({
					result: { finishReason: "error" },
				});
				await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
				queued = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "next turn",
					delivery: "queue",
				});
				await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
				// Let the failed send join recovery before resolving startup.
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(start).toHaveBeenCalledTimes(2);
				expect(updateSessionConnection).toHaveBeenCalledTimes(2);
				finishNew({ sessionId });
				await expect(replacementSend).resolves.toMatchObject({
					result: { hubInterrupted: true },
				});
				await expect(queued).resolves.toMatchObject({ queued: true });
				expect(stop).toHaveBeenCalledOnce();
				expect(ctx.liveSessions.get(sessionId)).toBe(replacement);
			} finally {
				finishOld?.({ sessionId });
				await first;
				await new Promise((resolve) => setTimeout(resolve, 0));
				finishNew?.({ sessionId });
				await Promise.all([replacementSend, queued]);
			}
		});

		it.each([
			30_000,
			null,
		])("bounds replacement recovery including a cancelled startup (%s)", async (oldStartupDelay) => {
			vi.useFakeTimers();
			const { ctx, send, sessionId, start, updateSessionConnection } =
				createContext();
			let finishOld!: (result: { sessionId: string }) => void;
			start.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishOld = resolve;
					}),
			);
			send.mockRejectedValue(missing(sessionId));
			updateSessionConnection
				.mockRejectedValue(transportLost())
				.mockRejectedValueOnce(missing(sessionId));
			const first = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "old turn",
			});
			let replacementSend: Promise<unknown> | undefined;
			let laterSend: Promise<unknown> | undefined;
			try {
				await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
				await handleChatSessionCommand(ctx, { action: "stop", sessionId });
				const oldSession = ctx.liveSessions.get(sessionId);
				if (!oldSession) throw new Error("Expected stopped projection");
				const replacement = {
					...oldSession,
					busy: false,
					status: "idle" as const,
				};
				ctx.liveSessions.set(sessionId, replacement);
				let finished = false;
				replacementSend = handleChatSessionCommand(ctx, {
					action: "send",
					sessionId,
					prompt: "replacement turn",
				}).then((result) => {
					finished = true;
					return result;
				});
				await vi.advanceTimersByTimeAsync(0);
				if (oldStartupDelay !== null) {
					await vi.advanceTimersByTimeAsync(oldStartupDelay);
					finishOld({ sessionId });
					await vi.advanceTimersByTimeAsync(0);
				}
				await vi.advanceTimersByTimeAsync(59_999 - (oldStartupDelay ?? 0));
				expect(finished).toBe(false);
				await vi.advanceTimersByTimeAsync(1);
				expect(finished).toBe(true);
				await expect(replacementSend).resolves.toMatchObject({
					result: { finishReason: "error" },
				});
				expect(start).toHaveBeenCalledOnce();
				if (oldStartupDelay === null) {
					// Returning at the deadline must not release the underlying
					// startup barrier: a further send still waits for registration.
					updateSessionConnection.mockRejectedValue(missing(sessionId));
					ctx.liveSessions.set(sessionId, { ...replacement, status: "idle" });
					laterSend = handleChatSessionCommand(ctx, {
						action: "send",
						sessionId,
						prompt: "retry",
					});
					await vi.advanceTimersByTimeAsync(0);
					expect(start).toHaveBeenCalledOnce();
					finishOld({ sessionId });
					await vi.advanceTimersByTimeAsync(0);
					await expect(laterSend).resolves.toMatchObject({
						result: { hubInterrupted: true },
					});
					expect(start).toHaveBeenCalledTimes(2);
				}
			} finally {
				finishOld?.({ sessionId });
				await vi.advanceTimersByTimeAsync(60_000);
				await Promise.all([first, replacementSend, laterSend]);
				vi.useRealTimers();
			}
		});

		it("shares an in-flight rebuild with a queued send without stopping it", async () => {
			const { ctx, send, sessionId, start, stop, updateSessionConnection } =
				createContext();
			let finishStart!: (result: { sessionId: string }) => void;
			start.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishStart = resolve;
					}),
			);
			send
				.mockRejectedValueOnce(missing(sessionId))
				.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValue(missing(sessionId));
			const first = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "first",
			});
			await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
			const queued = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "next",
				delivery: "queue",
			});
			await vi.waitFor(() =>
				expect(send.mock.calls.length).toBeGreaterThanOrEqual(2),
			);
			finishStart({ sessionId });
			const [firstResponse, queuedResponse] = await Promise.all([
				first,
				queued,
			]);
			expect(start).toHaveBeenCalledOnce();
			expect(stop).not.toHaveBeenCalled();
			expect(firstResponse).toMatchObject({ result: { hubInterrupted: true } });
			expect(queuedResponse).toMatchObject({ queued: true });
		});

		it("recovers hub loss during an attached session's connection refresh", async () => {
			const { ctx, send, sessionId, start, updateSessionConnection } =
				createContext({ attachedViaHub: true });
			updateSessionConnection
				.mockRejectedValueOnce(missing(sessionId))
				.mockRejectedValueOnce(missing(sessionId));
			const response = await handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
				config: { ...baseConfig },
			});
			expect(start).toHaveBeenCalledOnce();
			expect(send).toHaveBeenCalledOnce();
			expect(response).toMatchObject({ result: { finishReason: "completed" } });
		});

		it("does not start a rebuild when stopped while loading recovery state", async () => {
			const {
				ctx,
				send,
				sessionId,
				start,
				readSessionCompactionState,
				updateSessionConnection,
			} = createContext();
			let finishRead!: () => void;
			readSessionCompactionState.mockImplementationOnce(
				() =>
					new Promise<undefined>((resolve) => {
						finishRead = () => resolve(undefined);
					}),
			);
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));
			const pending = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			await vi.waitFor(() =>
				expect(readSessionCompactionState).toHaveBeenCalledOnce(),
			);
			await handleChatSessionCommand(ctx, { action: "stop", sessionId });
			finishRead();
			expect(await pending).toMatchObject({
				result: { finishReason: "error" },
			});
			expect(start).not.toHaveBeenCalled();
		});

		it("undoes a rebuild stopped while startup was in flight", async () => {
			const { ctx, send, sessionId, start, stop, updateSessionConnection } =
				createContext();
			let finishStart!: (result: { sessionId: string }) => void;
			start.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishStart = resolve;
					}),
			);
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));
			const pending = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
			await handleChatSessionCommand(ctx, { action: "stop", sessionId });
			finishStart({ sessionId });
			expect(await pending).toMatchObject({
				result: { finishReason: "error" },
			});
			await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
		});

		it("leaves a newly attached session alone after a cancelled rebuild", async () => {
			const { ctx, send, sessionId, start, stop, updateSessionConnection } =
				createContext();
			let finishStart!: (result: { sessionId: string }) => void;
			start.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishStart = resolve;
					}),
			);
			send.mockRejectedValueOnce(missing(sessionId));
			updateSessionConnection.mockRejectedValueOnce(missing(sessionId));
			const pending = handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			});
			await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
			await handleChatSessionCommand(ctx, { action: "stop", sessionId });
			const previous = ctx.liveSessions.get(sessionId);
			if (!previous) throw new Error("Expected a live session after stop");
			const replacement = {
				...previous,
				attachedViaHub: true,
			};
			ctx.liveSessions.set(sessionId, replacement);
			finishStart({ sessionId });
			expect(await pending).toMatchObject({
				result: { finishReason: "error" },
			});
			expect(stop).toHaveBeenCalledOnce();
			expect(ctx.liveSessions.get(sessionId)).toBe(replacement);
		});
	});
});

describe("workspace metadata prewarming", () => {
	it("reuses one in-flight scan and consumes it only once", async () => {
		let resolveFirst: ((value: string) => void) | undefined;
		const firstResult = new Promise<string>((resolve) => {
			resolveFirst = resolve;
		});
		const load = vi
			.fn<(cwd: string) => Promise<string>>()
			.mockImplementationOnce(async () => await firstResult)
			.mockResolvedValueOnce("fresh metadata");
		const cwd = "/tmp/cline-desktop-prewarm-reuse";

		prewarmWorkspaceMetadata(cwd, load);
		const consumed = consumeWorkspaceMetadata(cwd, load);
		expect(load).toHaveBeenCalledTimes(1);
		resolveFirst?.("prewarmed metadata");

		await expect(consumed).resolves.toBe("prewarmed metadata");
		await expect(consumeWorkspaceMetadata(cwd, load)).resolves.toBe(
			"fresh metadata",
		);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("evicts failed scans so the next session can retry", async () => {
		const load = vi
			.fn<(cwd: string) => Promise<string>>()
			.mockRejectedValueOnce(new Error("git unavailable"))
			.mockResolvedValueOnce("recovered metadata");
		const cwd = "/tmp/cline-desktop-prewarm-retry";

		prewarmWorkspaceMetadata(cwd, load);
		await expect(consumeWorkspaceMetadata(cwd, load)).rejects.toThrow(
			"git unavailable",
		);
		await expect(consumeWorkspaceMetadata(cwd, load)).resolves.toBe(
			"recovered metadata",
		);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("keeps different workspaces in separate single-flight entries", () => {
		const load = vi.fn(async (cwd: string) => `metadata for ${cwd}`);

		prewarmWorkspaceMetadata("/tmp/cline-desktop-prewarm-a", load);
		prewarmWorkspaceMetadata("/tmp/cline-desktop-prewarm-b", load);

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("refreshes a prewarm that is older than the startup window", async () => {
		const load = vi
			.fn<(cwd: string) => Promise<string>>()
			.mockResolvedValueOnce("startup metadata")
			.mockResolvedValueOnce("current metadata");
		const cwd = "/tmp/cline-desktop-prewarm-expired";

		prewarmWorkspaceMetadata(cwd, load, () => 0);
		await expect(
			consumeWorkspaceMetadata(
				cwd,
				load,
				() => WORKSPACE_METADATA_PREWARM_TTL_MS + 1,
			),
		).resolves.toBe("current metadata");
		expect(load).toHaveBeenCalledTimes(2);
	});
});

describe("runtime slash command expansion on send", () => {
	const tempRoots: string[] = [];
	let originalClineDir: string;
	beforeEach(() => {
		originalClineDir = resolveClineDir();
		const settingsRoot = mkdtempSync(
			join(tmpdir(), "desktop-command-settings-"),
		);
		tempRoots.push(settingsRoot);
		setClineDir(settingsRoot);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		setClineDir(originalClineDir);
		for (const dir of tempRoots) {
			rmSync(dir, { recursive: true, force: true });
		}
		tempRoots.length = 0;
	});

	function goalCatalog(workspacePath: string) {
		return {
			catalog: { workspacePath, status: "ready", commands: [{ name: "goal" }] },
		};
	}

	function createWorkspaceWithSkill(): string {
		const workspace = mkdtempSync(join(tmpdir(), "desktop-slash-send-"));
		tempRoots.push(workspace);
		const skillDir = join(workspace, ".cline", "skills", "desktop-send-skill");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: desktop-send-skill
---
Follow the desktop send skill instructions.`,
		);
		const workflowsDir = join(workspace, ".cline", "workflows");
		mkdirSync(workflowsDir, { recursive: true });
		writeFileSync(
			join(workflowsDir, "desktop-send-workflow.md"),
			`---
name: desktop-send-workflow
---
Follow the desktop send workflow instructions.`,
		);
		return workspace;
	}

	function createContext(workspace: string) {
		const sessionId = "slash-expansion-session";
		const send = vi.fn(async (_input?: unknown) => ({
			text: "done",
			finishReason: "completed",
			messages: [],
		}));
		const session = {
			config: { provider: "cline", model: "test-model", cwd: workspace },
			messages: [],
			promptsInQueue: [],
			busy: false,
			startedAt: Date.now(),
			status: "idle",
			prompt: undefined as string | undefined,
		};
		const updatePendingPrompt = vi.fn(
			async (input: { promptId: string; prompt?: string }) => ({
				updated: true,
				prompt: { id: input.promptId, prompt: input.prompt },
				prompts: [],
			}),
		);
		const ctx = {
			liveSessions: new Map([[sessionId, session]]),
			restoringWorkspacePaths: new Set(),
			streamIndices: new Map(),
			wsClients: new Set(),
			...localRuntimeContext(
				{
					send,
					pendingPrompts: {
						list: vi.fn(async () => []),
						update: updatePendingPrompt,
					},
				},
				{ sessionIds: [sessionId], workspaceRoot: workspace },
			),
		} as unknown as SidecarContext;
		return { ctx, send, session, sessionId, updatePendingPrompt };
	}

	it("sends a skill command through as typed for the skills tool", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, session, sessionId } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/desktop-send-skill write the docs",
		});

		// Skills are not expanded into the user message: the runtime's skills
		// tool loads the instructions, and the persisted transcript keeps the
		// typed command.
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: "/desktop-send-skill write the docs",
			}),
		);
		expect(session.prompt).toBe("/desktop-send-skill write the docs");
	});

	it.each([
		"local",
		"ssh",
	] as const)("dispatches plugin commands through the owning %s hub", async (kind) => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, sessionId } = createContext(workspace);
		const binding = ctx.runtimeBindings.get("local");
		if (!binding) throw new Error("Missing test binding");
		binding.kind = kind;
		const liveSession = ctx.liveSessions.get(sessionId);
		if (liveSession) liveSession.config.apiKey = "test-key";
		binding.sessionManager.updateSessionConnection = vi.fn(async () => {});
		const command = vi.fn(async (name: string) => ({
			version: "v1" as const,
			ok: true,
			payload:
				name === "plugins.commands.list"
					? goalCatalog(workspace)
					: {
							result: {
								reply: "Goal set",
								submitPrompt: "expanded  goal\nnext line",
							},
						},
		}));
		binding.hubClient.command = command;
		const result = await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/goal original",
		});
		expect(result).toMatchObject({
			result: { finishReason: "completed", text: "done" },
		});
		expect(command).toHaveBeenCalledWith(
			"plugins.commands.run",
			expect.objectContaining({
				workspacePath: workspace,
				sessionId,
				prompt: "/goal original",
			}),
			sessionId,
			{ timeoutMs: null, retryAfterDispatch: false },
		);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ prompt: "expanded  goal\nnext line" }),
		);
	});

	it("targets the session's workspace root when its cwd is a subdirectory", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, session, sessionId } = createContext(workspace);
		Object.assign(session.config, {
			cwd: join(workspace, "packages", "app"),
			workspaceRoot: workspace,
		});
		const binding = ctx.runtimeBindings.get("local");
		if (!binding) throw new Error("Missing test binding");
		const command = vi.fn(async (name: string) => ({
			version: "v1" as const,
			ok: true,
			payload:
				name === "plugins.commands.list"
					? goalCatalog(workspace)
					: { result: { reply: "Goal set" } },
		}));
		binding.hubClient.command = command;
		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/goal original",
		});
		expect(command).toHaveBeenCalledWith(
			"plugins.commands.run",
			expect.objectContaining({ workspacePath: workspace, sessionId }),
			sessionId,
			{ timeoutMs: null, retryAfterDispatch: false },
		);
	});

	it("still sends a skill command when the plugin catalog cannot be read", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, sessionId } = createContext(workspace);
		const binding = ctx.runtimeBindings.get("local");
		if (!binding) throw new Error("Missing test binding");
		const command = vi.fn(async () => {
			throw new Error("hub connection closed");
		});
		binding.hubClient.command = command;

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/desktop-send-skill write the docs",
		});

		expect(command).not.toHaveBeenCalledWith(
			"plugins.commands.run",
			expect.anything(),
			expect.anything(),
			expect.anything(),
		);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: "/desktop-send-skill write the docs",
			}),
		);
	});

	it("expands a skill command in yolo mode, where the skills tool is unavailable", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, session, sessionId } = createContext(workspace);
		(session.config as Record<string, unknown>).mode = "yolo";

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/desktop-send-skill write the docs",
		});

		const skillDir = join(workspace, ".cline", "skills", "desktop-send-skill");
		// The yolo preset has no skills tool, so textual expansion is the only
		// way the instructions reach the model.
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: `<skill-root>${skillDir}</skill-root>\nFollow the desktop send skill instructions. write the docs`,
			}),
		);
	});

	it("expands a leading workflow command into its instructions", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, session, sessionId } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/desktop-send-workflow ship it",
		});

		// Workflows are not served by the skills tool, so they keep textual
		// expansion.
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: "Follow the desktop send workflow instructions. ship it",
			}),
		);
		// The session's display prompt keeps the raw token.
		expect(session.prompt).toBe("/desktop-send-workflow ship it");
	});

	it("keeps a skill command as typed when a queued prompt is edited", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, sessionId, updatePendingPrompt } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "update_pending_prompt",
			sessionId,
			promptId: "queued-1",
			prompt: "/desktop-send-skill later please",
		});

		expect(updatePendingPrompt).toHaveBeenCalledWith({
			sessionId,
			promptId: "queued-1",
			prompt: "/desktop-send-skill later please",
		});
	});

	it("expands a workflow command when a queued prompt is edited", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, sessionId, updatePendingPrompt } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "update_pending_prompt",
			sessionId,
			promptId: "queued-2",
			prompt: "/desktop-send-workflow later please",
		});

		expect(updatePendingPrompt).toHaveBeenCalledWith({
			sessionId,
			promptId: "queued-2",
			prompt: "Follow the desktop send workflow instructions. later please",
		});
	});

	it("rewrites a team command when a queued prompt is edited", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, sessionId, updatePendingPrompt } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "update_pending_prompt",
			sessionId,
			promptId: "queued-team",
			prompt: "/team inspect the app",
		});

		expect(updatePendingPrompt).toHaveBeenCalledWith({
			sessionId,
			promptId: "queued-team",
			prompt:
				'<user_command slash="team">spawn a team of agents for the following task: inspect the app</user_command>',
		});
	});

	it.each([
		false,
		true,
	])("expands a user /cloud workflow (Cloud sessions enabled: %s)", async (enabled) => {
		const workspace = createWorkspaceWithSkill();
		const workflowsDir = join(workspace, ".cline", "workflows");
		writeFileSync(
			join(workflowsDir, "cloud.md"),
			`---
name: cloud
---
Follow the user cloud workflow instructions.`,
		);
		const { ctx, send, sessionId } = createContext(workspace);

		if (enabled) enableCloudHandoffGates();
		else process.env.CLINE_CODE_CLOUD_AGENTS = "0";
		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/cloud please",
		});
		expect(send).toHaveBeenLastCalledWith(
			expect.objectContaining({
				prompt: "Follow the user cloud workflow instructions. please",
			}),
		);
	});

	it("leaves built-in and unknown slash commands untouched", async () => {
		const workspace = createWorkspaceWithSkill();
		const { ctx, send, sessionId } = createContext(workspace);

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/fork",
		});
		expect(send).toHaveBeenLastCalledWith(
			expect.objectContaining({ prompt: "/fork" }),
		);

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/not-a-real-command hello",
		});
		expect(send).toHaveBeenLastCalledWith(
			expect.objectContaining({ prompt: "/not-a-real-command hello" }),
		);
	});
});

describe("/compact", () => {
	function createCompactContext(options: {
		busy?: boolean;
		messages?: unknown[];
		config?: Record<string, unknown>;
	}) {
		const sessionId = "compact-session";
		const wsSend = vi.fn();
		const send = vi.fn();
		const updateSessionCompactionState = vi.fn(async () => ({
			updated: true,
		}));
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{
						config: options.config ?? {
							provider: "cline",
							model: "test-model",
						},
						messages: [],
						promptsInQueue: [],
						busy: options.busy ?? false,
						startedAt: Date.now(),
						status: options.busy ? "running" : "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			streamIndices: new Map(),
			wsClients: new Set([{ send: wsSend }]),
			...localRuntimeContext(
				{
					send,
					get: vi.fn(async () => ({ status: "idle" })),
					readMessages: vi.fn(async () => options.messages ?? []),
					updateSessionCompactionState,
					stop: vi.fn(async () => undefined),
					pendingPrompts: { list: vi.fn(async () => []) },
				},
				{ sessionIds: [sessionId] },
			),
		} as unknown as SidecarContext;
		const readCommandOutput = () =>
			wsSend.mock.calls
				.map(
					([encoded]) =>
						JSON.parse(String(encoded)) as {
							event: { name: string; payload: Record<string, unknown> };
						},
				)
				.find((message) => message.event.name === "chat_command_output")?.event
				.payload;
		return {
			ctx,
			send,
			sessionId,
			readCommandOutput,
			updateSessionCompactionState,
		};
	}

	it("compacts with the session's connection settings and saves the result", async () => {
		const summary = { role: "user", content: "Context summary" };
		const compact = vi.fn(async () => ({ messages: [summary] }));
		createContextCompactionPrepareTurnMock.mockReturnValueOnce(compact);
		const {
			ctx,
			send,
			sessionId,
			readCommandOutput,
			updateSessionCompactionState,
		} = createCompactContext({
			config: {
				provider: "compact-test-provider",
				model: "test-model",
				apiKey: "test-key",
				baseUrl: "https://proxy.example/v1",
				headers: { "X-Team": "desktop" },
			},
			messages: [
				{ role: "user", content: "first prompt" },
				{ role: "assistant", content: "first response" },
			],
		});

		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});

		expect(createContextCompactionPrepareTurnMock).toHaveBeenLastCalledWith(
			expect.objectContaining({
				providerId: "compact-test-provider",
				modelId: "test-model",
				apiKey: "test-key",
				baseUrl: "https://proxy.example/v1",
				headers: { "X-Team": "desktop" },
				compaction: { enabled: true },
			}),
			{ mode: "manual" },
		);
		expect(updateSessionCompactionState).toHaveBeenCalledWith(
			sessionId,
			expect.objectContaining({
				source_message_count: 2,
				messages: [summary],
			}),
		);
		expect(send).not.toHaveBeenCalled();
		expect(readCommandOutput()).toMatchObject({
			text: "Compacted context from 2 to 1 messages.",
		});
	});

	it.each([
		"abort",
		"stop",
		"reset",
	] as const)("cancels manual compaction on %s without saving a partial summary", async (action) => {
		let signal!: AbortSignal;
		const compact = vi.fn(({ abortSignal }: { abortSignal: AbortSignal }) => {
			signal = abortSignal;
			return new Promise((resolve) => {
				// Even a provider that returns a partial summary on abort must not save it.
				abortSignal.addEventListener(
					"abort",
					() =>
						resolve({
							messages: [{ role: "user", content: "partial summary" }],
						}),
					{ once: true },
				);
			});
		});
		createContextCompactionPrepareTurnMock.mockReturnValueOnce(compact);
		const { ctx, sessionId, readCommandOutput, updateSessionCompactionState } =
			createCompactContext({
				messages: [{ role: "user", content: "original history" }],
			});
		const pending = handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});
		await vi.waitFor(() => expect(compact).toHaveBeenCalledOnce());
		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "/compact",
			}),
		).rejects.toThrow("Compaction is in progress");
		await handleChatSessionCommand(ctx, { action, sessionId });
		await pending;
		expect(signal.aborted).toBe(true);
		expect(updateSessionCompactionState).not.toHaveBeenCalled();
		expect(readCommandOutput()).toMatchObject({
			text: "Compaction cancelled.",
		});

		createContextCompactionPrepareTurnMock.mockReturnValueOnce(async () => ({
			messages: [{ role: "user", content: "complete summary" }],
		}));
		await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});
		expect(updateSessionCompactionState).toHaveBeenCalledOnce();
	});

	it("refuses a send during compaction in a chat whose plugins changed instead of holding it", async () => {
		const compact = vi.fn(
			({ abortSignal }: { abortSignal: AbortSignal }) =>
				new Promise((resolve) => {
					abortSignal.addEventListener(
						"abort",
						() => resolve({ messages: [] }),
						{ once: true },
					);
				}),
		);
		createContextCompactionPrepareTurnMock.mockReturnValueOnce(compact);
		const { ctx, send, sessionId } = createCompactContext({
			messages: [{ role: "user", content: "original history" }],
		});
		const session = ctx.liveSessions.get(sessionId);
		if (!session) throw new Error("missing session");
		session.pluginsStale = true;
		const pending = handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});
		await vi.waitFor(() => expect(compact).toHaveBeenCalledOnce());

		await expect(
			handleChatSessionCommand(ctx, {
				action: "send",
				sessionId,
				prompt: "hello",
			}),
		).rejects.toThrow("Compaction is in progress");

		await handleChatSessionCommand(ctx, { action: "abort", sessionId });
		await pending;
		expect(send).not.toHaveBeenCalled();
		expect(session.pluginsStale).toBe(true);
	});

	it("refuses to compact while a turn is running without reaching the model", async () => {
		const { ctx, send, sessionId, readCommandOutput } = createCompactContext({
			busy: true,
		});

		const result = await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});

		expect(result).toEqual({ sessionId, ok: true, commandHandled: true });
		expect(send).not.toHaveBeenCalled();
		expect(readCommandOutput()).toMatchObject({
			sessionId,
			command: "compact",
			text: expect.stringContaining("Cannot compact while a response"),
		});
	});

	it("reports an empty session instead of sending the prompt", async () => {
		const { ctx, send, sessionId, readCommandOutput } = createCompactContext({
			messages: [],
		});

		const result = await handleChatSessionCommand(ctx, {
			action: "send",
			sessionId,
			prompt: "/compact",
		});

		expect(result).toEqual({ sessionId, ok: true, commandHandled: true });
		expect(send).not.toHaveBeenCalled();
		expect(readCommandOutput()).toMatchObject({
			text: "No messages to compact.",
		});
	});
});

describe("mistake-limit prompt", () => {
	function createPromptContext() {
		const send = vi.fn();
		const steer = vi.fn(async () => undefined);
		const ctx = {
			wsClients: new Set([{ send }]),
			streamIndices: new Map(),
			pendingQuestions: new Map(),
			liveSessions: new Map(),
			...localRuntimeContext({
				send: steer,
				stop: vi.fn(async () => {}),
				abort: vi.fn(async () => {}),
			}),
		} as unknown as SidecarContext;
		const readQuestionRequest = () => {
			const raw = send.mock.calls
				.map(
					([encoded]) =>
						JSON.parse(String(encoded)) as {
							event: { name: string; payload: Record<string, unknown> };
						},
				)
				.find((message) => message.event.name === "ask_question_requested");
			return raw?.event.payload as
				| {
						requestId: string;
						sessionId: string;
						question: string;
						options: string[];
				  }
				| undefined;
		};
		return { ctx, steer, readQuestionRequest };
	}
	const limitContext = {
		iteration: 15,
		consecutiveMistakes: 6,
		maxConsecutiveMistakes: 6,
		reason: "tool_execution_failed" as const,
		details:
			"Detected 5 consecutive identical calls to `editor`; stopping to avoid a loop.",
	};

	it("decides Continue only after recovery guidance is queued", async () => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		let finishSteering!: () => void;
		steer.mockImplementationOnce(
			() =>
				new Promise<undefined>((resolve) => {
					finishSteering = () => resolve(undefined);
				}),
		);
		const recovery = createDesktopMistakeRecovery(ctx, () => "session-1");
		const decision = recovery.onConsecutiveMistakeLimitReached(limitContext);
		expect(recovery.onConsecutiveMistakeLimitReached(limitContext)).toBe(
			decision,
		);
		let decided = false;
		void decision.then(() => {
			decided = true;
		});
		await Promise.resolve();
		expect(decided).toBe(false);
		expect(ctx.pendingQuestions.size).toBe(1);
		resolveSidecarAskQuestion(
			ctx,
			readQuestionRequest()?.requestId ?? "",
			"Try a different approach",
		);
		await Promise.resolve();
		expect(steer).toHaveBeenCalledTimes(1);
		expect(decided).toBe(false);
		finishSteering();
		await expect(decision).resolves.toMatchObject({ action: "continue" });
	});

	it("leaves ordinary questions alone when cancelling a mistake prompt", async () => {
		const { ctx, readQuestionRequest } = createPromptContext();
		const decision = createDesktopMistakeLimitPrompt(
			ctx,
			() => "session-1",
		)(limitContext);
		const mistakeRequestId = readQuestionRequest()?.requestId;
		const normalQuestion = requestSidecarAskQuestion(
			ctx,
			"Which file?",
			["a", "b"],
			{ sessionId: "session-1", agentId: "desktop", iteration: 1 },
		);
		await handleChatSessionCommand(ctx, {
			action: "abort",
			sessionId: "session-1",
		});
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(1);
		const remaining = [...ctx.pendingQuestions.values()][0];
		expect(remaining.item.requestId).not.toBe(mistakeRequestId);
		resolveSidecarAskQuestion(ctx, remaining.item.requestId, "a");
		await expect(normalQuestion).resolves.toBe("a");
	});

	it.each([
		"answer",
		"abort",
	] as const)("decides Stop on %s", async (action) => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const recovery = createDesktopMistakeRecovery(ctx, () => "session-1");
		const decision = recovery.onConsecutiveMistakeLimitReached(limitContext);
		if (action === "answer") {
			resolveSidecarAskQuestion(
				ctx,
				readQuestionRequest()?.requestId ?? "",
				"Stop this run",
			);
		} else {
			await handleChatSessionCommand(ctx, {
				action: "abort",
				sessionId: "session-1",
			});
		}
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(steer).not.toHaveBeenCalled();
	});

	it("asks the active session's user instead of stopping silently", async () => {
		const { ctx, readQuestionRequest } = createPromptContext();
		// Session ids are only known after start() resolves; the prompt must
		// read the id at prompt time, not at construction time.
		let sessionId = "";
		const decide = createDesktopMistakeLimitPrompt(ctx, () => sessionId);
		sessionId = "session-late";

		const decision = decide(limitContext);
		const request = readQuestionRequest();
		expect(request).toMatchObject({
			sessionId: "session-late",
			options: ["Try a different approach", "Stop this run"],
		});
		expect(request?.question).toContain("repeated mistakes or tool calls");
		expect(request?.question).toContain("identical calls to `editor`");

		expect(
			resolveSidecarAskQuestion(ctx, request?.requestId ?? "", "Stop this run"),
		).toBe(true);
		await expect(decision).resolves.toEqual({
			action: "stop",
			reason: "stopped after mistake_limit_reached prompt",
		});
	});

	it("delivers recovery guidance only through steering", async () => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");

		const decision = decide(limitContext);
		const request = readQuestionRequest();
		resolveSidecarAskQuestion(
			ctx,
			request?.requestId ?? "",
			"Try a different approach",
		);

		const result = await decision;
		expect(result).toEqual({ action: "continue" });
		expect(steer).toHaveBeenCalledExactlyOnceWith({
			sessionId: "session-1",
			prompt: expect.stringContaining("Do not repeat the same call"),
			delivery: "steer",
		});
		expect(steer).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: expect.stringContaining("identical calls to `editor`"),
			}),
		);
	});

	it.each([
		"stop",
		" STOP THIS RUN ",
		"2",
		"no",
	])("treats the free-text answer %s as Stop, like the CLI", async (answer) => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const decision = createDesktopMistakeLimitPrompt(
			ctx,
			() => "session-1",
		)(limitContext);
		resolveSidecarAskQuestion(
			ctx,
			readQuestionRequest()?.requestId ?? "",
			answer,
		);
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(steer).not.toHaveBeenCalled();
	});

	it.each([
		"rejected",
		"unavailable",
	])("decides Stop when steering is %s", async (failure) => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		if (failure === "rejected")
			steer.mockRejectedValueOnce(new Error("Disconnected"));
		else ctx.runtimeBindings.clear();
		const recovery = createDesktopMistakeRecovery(ctx, () => "session-1");
		const decision = recovery.onConsecutiveMistakeLimitReached(limitContext);
		resolveSidecarAskQuestion(
			ctx,
			readQuestionRequest()?.requestId ?? "",
			"Try a different approach",
		);
		await expect(decision).resolves.toMatchObject({
			action: "stop",
			reason: expect.stringContaining("Could not send recovery guidance"),
		});
		expect(ctx.pendingQuestions.size).toBe(0);
	});

	it("passes free-text answers through as user guidance", async () => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");
		const decision = decide(limitContext);
		resolveSidecarAskQuestion(
			ctx,
			readQuestionRequest()?.requestId ?? "",
			"read the file first, then edit",
		);
		await expect(decision).resolves.toEqual({ action: "continue" });
		expect(steer).toHaveBeenCalledExactlyOnceWith({
			sessionId: "session-1",
			prompt: expect.stringContaining(
				"User guidance: read the file first, then edit",
			),
			delivery: "steer",
		});
	});

	it("reuses Continue for already-started iterations and asks again for new mistakes", async () => {
		const { ctx, steer } = createPromptContext();
		ctx.liveSessions.set("session-1", {
			config: {},
			messages: [],
			promptsInQueue: [],
			busy: true,
			startedAt: 0,
			status: "running",
		});
		const startIteration = (iteration: number) =>
			handleCoreSessionEvent(ctx, {
				type: "agent_event",
				payload: {
					sessionId: "session-1",
					event: { type: "iteration_start", iteration },
				},
			});
		const answer = (value: string) => {
			const pending = [...ctx.pendingQuestions.values()][0];
			expect(pending).toBeDefined();
			resolveSidecarAskQuestion(ctx, pending.item.requestId, value);
		};
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");
		startIteration(15);
		const first = decide(limitContext);
		// The model can advance while the client decision is pending.
		startIteration(20);
		// Do not extend the covered iterations while waiting for the hub's
		// steering acknowledgement: a newer step may already have the guidance.
		steer.mockImplementationOnce(async () => {
			startIteration(21);
			return undefined;
		});
		answer("Try a different approach");
		await expect(first).resolves.toMatchObject({ action: "continue" });

		// A batch can have many failures in one iteration, followed by more
		// failures queued before the user answered. None needs another prompt.
		for (const iteration of [
			...Array<number>(20).fill(15),
			16,
			17,
			18,
			19,
			20,
		]) {
			await expect(decide({ ...limitContext, iteration })).resolves.toEqual({
				action: "continue",
			});
		}
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(steer).toHaveBeenCalledTimes(1);

		startIteration(21);
		const next = decide({ ...limitContext, iteration: 21 });
		answer("Try a different approach");
		await expect(next).resolves.toMatchObject({ action: "continue" });
		expect(steer).toHaveBeenCalledTimes(2);

		// A new user run must not inherit the previous run's decision, even
		// though its iteration numbers start over.
		startIteration(1);
		startIteration(5);
		const newRun = decide({ ...limitContext, iteration: 5 });
		answer("Stop this run");
		await expect(newRun).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(steer).toHaveBeenCalledTimes(2);
	});

	it("falls back to stopping when no session owns the question", async () => {
		const { ctx, steer } = createPromptContext();
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "");
		await expect(decide(limitContext)).resolves.toEqual({
			action: "stop",
			reason: `mistake_limit_reached: ${limitContext.details}`,
		});
		expect(steer).not.toHaveBeenCalled();
	});

	it("removes an aborted run's question and rejects late answers", async () => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");
		const decision = decide(limitContext);
		const request = readQuestionRequest();
		expect(ctx.pendingQuestions.size).toBe(1);
		await handleChatSessionCommand(ctx, {
			action: "abort",
			sessionId: "session-1",
		});
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(
			resolveSidecarAskQuestion(
				ctx,
				request?.requestId ?? "",
				"Try a different approach",
			),
		).toBe(false);
		expect(steer).not.toHaveBeenCalled();
	});

	it.each([
		"stop",
		"abort",
		"reset",
	] as const)("cancels only the owning session's questions on %s", async (action) => {
		const { ctx } = createPromptContext();
		const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");
		const other = createDesktopMistakeLimitPrompt(
			ctx,
			() => "session-2",
		)(limitContext);
		const decision = decide(limitContext);
		await handleChatSessionCommand(ctx, { action, sessionId: "session-1" });
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(
			[...ctx.pendingQuestions.values()].map((p) => p.item.sessionId),
		).toEqual(["session-2"]);
		await handleChatSessionCommand(ctx, {
			action: "abort",
			sessionId: "session-2",
		});
		await other;
		expect(ctx.pendingQuestions.size).toBe(0);
	});

	it("times out an unanswered question and removes it from polling", async () => {
		vi.useFakeTimers();
		try {
			const { ctx, steer } = createPromptContext();
			const decide = createDesktopMistakeLimitPrompt(ctx, () => "session-1");
			const decision = decide(limitContext);
			await vi.advanceTimersByTimeAsync(5 * 60_000);
			await expect(decision).resolves.toMatchObject({ action: "stop" });
			expect(ctx.pendingQuestions.size).toBe(0);
			expect(steer).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		"run",
		"session",
	])("cancels the question when the %s ends externally", async (kind) => {
		const { ctx, steer, readQuestionRequest } = createPromptContext();
		const decision = createDesktopMistakeLimitPrompt(
			ctx,
			() => "session-1",
		)(limitContext);
		const requestId = readQuestionRequest()?.requestId ?? "";
		if (kind === "session")
			handleCoreSessionEvent(ctx, {
				type: "ended",
				payload: { sessionId: "session-1", reason: "stopped", ts: Date.now() },
			});
		else
			handleCoreSessionEvent(ctx, {
				type: "agent_event",
				payload: {
					sessionId: "session-1",
					event: {
						type: "done",
						reason: "aborted",
						text: "",
						iterations: 5,
						usage: { inputTokens: 0, outputTokens: 0 },
					},
				},
			});
		await expect(decision).resolves.toMatchObject({ action: "stop" });
		expect(ctx.pendingQuestions.size).toBe(0);
		expect(
			resolveSidecarAskQuestion(ctx, requestId, "Try a different approach"),
		).toBe(false);
		expect(steer).not.toHaveBeenCalled();
	});

	it("is wired into freshly started sessions as a local runtime option", async () => {
		const start = vi.fn(
			async (input: {
				config: Record<string, unknown>;
				localRuntime?: Record<string, unknown>;
			}) => {
				expect(input.config).not.toHaveProperty(
					"onConsecutiveMistakeLimitReached",
				);
				expect(
					typeof input.localRuntime?.onConsecutiveMistakeLimitReached,
				).toBe("function");
				// The SDK pauses the run on the decision itself; per-step hooks
				// would round-trip to the sidecar on every model and tool call.
				expect(input.config).not.toHaveProperty("hooks");
				expect(input.localRuntime).not.toHaveProperty("hooks");
				return {
					sessionId: "session-limit",
					manifest: { cwd: "/tmp/ws", workspace_root: "/tmp/ws" },
					manifestPath: "/tmp/session-limit.json",
					messagesPath: "/tmp/session-limit.messages.json",
				};
			},
		);
		const ctx = {
			liveSessions: new Map(),
			restoringWorkspacePaths: new Set(),
			...localRuntimeContext({ start }),
		} as unknown as SidecarContext;
		await handleChatSessionCommand(ctx, {
			action: "start",
			config: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
			},
		});
		expect(start).toHaveBeenCalledTimes(1);
	});
});

describe("queue steering routing", () => {
	it.each([
		undefined,
		"selected-prompt",
	])("routes steering with prompt ID %s", async (promptId) => {
		const result = { sessionId: "session", prompts: [], updated: false };
		const steerFirst = vi.fn(async () => result);
		const update = vi.fn(async () => result);
		const ctx = {
			liveSessions: new Map(),
			wsClients: new Set(),
			...localRuntimeContext({ pendingPrompts: { steerFirst, update } }),
		} as unknown as SidecarContext;
		await handleChatSessionCommand(ctx, {
			action: "steer_prompt",
			sessionId: "session",
			promptId,
		});
		if (promptId === undefined) {
			expect(steerFirst).toHaveBeenCalledWith({ sessionId: "session" });
			expect(update).not.toHaveBeenCalled();
		} else {
			expect(update).toHaveBeenCalledWith({
				sessionId: "session",
				promptId,
				delivery: "steer",
			});
			expect(steerFirst).not.toHaveBeenCalled();
		}
	});
});
