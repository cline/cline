import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk";
import type {
	AgentEvent,
	ClineCore,
	ProviderSettingsManager,
} from "@cline/core";
import type { MessageWithMetadata } from "@cline/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getModelsForProviderMock = vi.fn();
const getProviderMock = vi.fn();
const createCliCoreMock = vi.fn();
const resolveSystemPromptMock = vi.fn();

vi.mock("@cline/core", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@cline/core")>();
	return {
		...actual,
		Llms: {
			...actual.Llms,
			getModelsForProvider: getModelsForProviderMock,
			getProvider: getProviderMock,
		},
	};
});

vi.mock("../session/session", () => ({
	createCliCore: createCliCoreMock,
}));

vi.mock("../runtime/prompt", () => ({
	resolveSystemPrompt: resolveSystemPromptMock,
}));

vi.mock("./organizations", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./organizations")>();
	return {
		...actual,
		fetchClineOrganizations: vi.fn().mockResolvedValue(undefined),
	};
});

const { AcpAgent } = await import("./acpAgent");

function makeConnection() {
	return {
		sessionUpdate: vi.fn().mockResolvedValue(undefined),
		requestPermission: vi.fn().mockResolvedValue({
			outcome: { outcome: "selected", optionId: "allow_once" },
		}),
	} as unknown as AgentSideConnection;
}

function makeProviderSettingsManager(options: {
	lastUsedProvider?: string;
	settingsByProvider?: Record<
		string,
		{ provider: string; apiKey?: string; model?: string }
	>;
}): ProviderSettingsManager {
	const settingsByProvider = options.settingsByProvider ?? {};
	return {
		getProviderSettings: vi.fn(
			(providerId: string) => settingsByProvider[providerId],
		),
		getLastUsedProviderSettings: vi.fn(() =>
			options.lastUsedProvider
				? settingsByProvider[options.lastUsedProvider]
				: undefined,
		),
	} as unknown as ProviderSettingsManager;
}

function makeMockCore(overrides?: {
	messages?: MessageWithMetadata[];
	sessionRecord?: { provider?: string; model?: string };
	sendImpl?: (
		emit: (event: unknown) => void,
	) => Promise<{ text: string; finishReason: string; iterations: number }>;
}) {
	const listeners = new Set<(event: unknown) => void>();
	const emit = (event: unknown) => {
		for (const listener of listeners) {
			listener(event);
		}
	};
	const core = {
		get: vi.fn().mockResolvedValue(overrides?.sessionRecord),
		readMessages: vi.fn().mockResolvedValue(overrides?.messages ?? []),
		start: vi.fn().mockResolvedValue({ sessionId: "sess-1" }),
		send: vi.fn(async () => {
			if (overrides?.sendImpl) {
				return overrides.sendImpl(emit);
			}
			return { text: "ok", finishReason: "completed", iterations: 1 };
		}),
		abort: vi.fn().mockResolvedValue(undefined),
		dispose: vi.fn().mockResolvedValue(undefined),
		updateSessionModel: vi.fn().mockResolvedValue(undefined),
		subscribe: vi.fn((listener: (event: unknown) => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}),
	};
	return { core: core as unknown as ClineCore, spies: core, emit };
}

describe("AcpAgent model persistence, set_model, and run.failed handling", () => {
	const origEnv = { ...process.env };

	beforeEach(() => {
		delete process.env.CLINE_MODEL;
		delete process.env.CLINE_PROVIDER;
		delete process.env.CLINE_API_KEY;
		resolveSystemPromptMock.mockResolvedValue("system prompt");
		getModelsForProviderMock.mockImplementation(async (providerId: string) => {
			if (providerId === "cline-pass") {
				return {
					"cline-pass/default": { name: "Pass Default" },
					"cline-pass/opus-4.6": { name: "Pass Opus 4.6" },
				};
			}
			return {
				"cline-free/default": { name: "Free Default" },
				"anthropic/claude-sonnet-4": { name: "Claude Sonnet 4" },
				"anthropic/claude-opus-4": { name: "Claude Opus 4" },
			};
		});
		getProviderMock.mockImplementation(async (providerId: string) => ({
			id: providerId,
			name: providerId,
			defaultModelId:
				providerId === "cline-pass"
					? "cline-pass/default"
					: "cline-free/default",
		}));
	});

	afterEach(() => {
		process.env = { ...origEnv };
		vi.clearAllMocks();
	});

	it("uses persisted provider model in newSession when CLINE_MODEL is unset", async () => {
		const agent = new AcpAgent(makeConnection(), {
			providerSettingsManager: makeProviderSettingsManager({
				lastUsedProvider: "cline",
				settingsByProvider: {
					cline: {
						provider: "cline",
						apiKey: "sk-cline",
						model: "anthropic/claude-opus-4",
					},
				},
			}),
		});

		const created = await agent.newSession({
			cwd: process.cwd(),
			mcpServers: [],
		});

		expect(created.models?.currentModelId).toBe("anthropic/claude-opus-4");
	});

	it("restores saved session provider and model on loadSession before starting session manager", async () => {
		const { spies } = makeMockCore({
			sessionRecord: {
				provider: "cline",
				model: "anthropic/claude-sonnet-4",
			},
			messages: [
				{
					id: "m1",
					role: "user",
					content: [{ type: "text", text: "hi" }],
					ts: 1,
				},
			],
		});
		createCliCoreMock.mockResolvedValue(spies);

		const agent = new AcpAgent(makeConnection(), {
			providerSettingsManager: makeProviderSettingsManager({
				lastUsedProvider: "cline",
				settingsByProvider: {
					cline: {
						provider: "cline",
						apiKey: "sk-cline",
						model: "cline-free/default",
					},
				},
			}),
		});

		const loaded = await agent.loadSession({
			sessionId: "sess-1",
			cwd: process.cwd(),
			mcpServers: [],
		});

		expect(loaded.models?.currentModelId).toBe("anthropic/claude-sonnet-4");
		expect(spies.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({
					sessionId: "sess-1",
					providerId: "cline",
					modelId: "anthropic/claude-sonnet-4",
				}),
			}),
		);

		await agent.unstable_setSessionModel({
			sessionId: "sess-1",
			modelId: "anthropic/claude-opus-4",
		});
		expect(spies.updateSessionModel).toHaveBeenCalledWith(
			"sess-1",
			"anthropic/claude-opus-4",
		);

		await agent.setSessionConfigOption({
			sessionId: "sess-1",
			configId: "model",
			value: "cline-free/default",
		});
		expect(spies.updateSessionModel).toHaveBeenLastCalledWith(
			"sess-1",
			"cline-free/default",
		);
	});

	it("prefers lastUsedProvider credentials in tryRestoreAuth", async () => {
		const { spies } = makeMockCore({
			messages: [
				{
					id: "m1",
					role: "assistant",
					content: [{ type: "text", text: "hello" }],
					ts: 1,
					modelInfo: { provider: "cline-pass", id: "cline-pass/opus-4.6" },
				},
			],
		});
		createCliCoreMock.mockResolvedValue(spies);

		const agent = new AcpAgent(makeConnection(), {
			providerSettingsManager: makeProviderSettingsManager({
				lastUsedProvider: "cline-pass",
				settingsByProvider: {
					cline: { provider: "cline", apiKey: "sk-cline" },
					"cline-pass": { provider: "cline-pass", apiKey: "sk-pass" },
				},
			}),
		});

		const created = await agent.newSession({
			cwd: process.cwd(),
			mcpServers: [],
		});
		expect(
			created.configOptions?.find((option) => option.id === "provider")
				?.currentValue,
		).toBe("cline-pass");

		const loaded = await agent.loadSession({
			sessionId: "sess-1",
			cwd: process.cwd(),
			mcpServers: [],
		});
		expect(loaded.models?.currentModelId).toBe("cline-pass/opus-4.6");
	});

	it("surfaces unrecoverable agent errors and error finishReason as RequestError instead of end_turn", async () => {
		const { spies } = makeMockCore({
			sendImpl: async (emit) => {
				emit({
					type: "agent_event",
					payload: {
						sessionId: "sess-1",
						event: {
							type: "error",
							recoverable: false,
							error: new Error("upstream hub failure"),
							iteration: 1,
						} satisfies AgentEvent,
					},
				});
				return {
					text: "upstream hub failure",
					finishReason: "error",
					iterations: 1,
				};
			},
		});
		createCliCoreMock.mockResolvedValue(spies);

		const agent = new AcpAgent(makeConnection(), {
			providerSettingsManager: makeProviderSettingsManager({
				lastUsedProvider: "cline",
				settingsByProvider: {
					cline: { provider: "cline", apiKey: "sk-cline" },
				},
			}),
		});

		const { sessionId } = await agent.newSession({
			cwd: process.cwd(),
			mcpServers: [],
		});

		await expect(
			agent.prompt({
				sessionId,
				prompt: [{ type: "text", text: "run this" }],
			}),
		).rejects.toBeInstanceOf(RequestError);
	});

	it("rejects with RequestError when send returns finishReason=error without an error event", async () => {
		const { spies } = makeMockCore({
			sendImpl: async () => ({
				text: "upstream run.failed without event",
				finishReason: "error",
				iterations: 1,
			}),
		});
		createCliCoreMock.mockResolvedValue(spies);

		const agent = new AcpAgent(makeConnection(), {
			providerSettingsManager: makeProviderSettingsManager({
				lastUsedProvider: "cline",
				settingsByProvider: {
					cline: { provider: "cline", apiKey: "sk-cline" },
				},
			}),
		});

		const { sessionId } = await agent.newSession({
			cwd: process.cwd(),
			mcpServers: [],
		});

		await expect(
			agent.prompt({
				sessionId,
				prompt: [{ type: "text", text: "run this" }],
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining("upstream run.failed without event"),
		});
	});
});
